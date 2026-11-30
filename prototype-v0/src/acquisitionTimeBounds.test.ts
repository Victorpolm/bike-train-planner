import assert from "node:assert/strict";
import { it } from "node:test";
import { minimumStreetAccessMinutes } from "./acquisitionTimeBounds.ts";
import { plan } from "./api.ts";
import { categorize, DEFAULT_OPTIONS, solve, type Options } from "./model.ts";
import { CyclingClient } from "./cyclingClient.ts";
import { cyclingKey, samePlace, zeroCycling } from "./cycling.ts";
import { journeyClock } from "./journeyClock.ts";
import { haversineKm, type Place } from "./routing.ts";

const pace = { flatSpeedKmh: 25, electricAssist: false };
const from: Place = { label: "Zürich HB", stopId: "8503000", kind: "train", lat: 47.3781762, lon: 8.54021154 };
const to: Place = { label: "Laax GR, posta", stopId: "8509786", kind: "bus", lat: 46.806492, lon: 9.258086 };
const chur: Place = { label: "Chur", stopId: "8509000", kind: "train", lat: 46.85354, lon: 9.52866 };
const near: Place = { label: "Laax GR, Demvitg", stopId: "8574874", kind: "bus", lat: 46.8034, lon: 9.25727 };
const neighbor: Place = { label: "Fixture origin neighbor", stopId: "fixture-neighbor", kind: "bus", lat: from.lat + .001, lon: from.lon };
const start = new Date("2026-11-29T10:22:00+01:00");
const time = (minutes: number) => new Date(+start + minutes * 60_000).toISOString();
const station = (p: Place) => ({ id: p.stopId, name: p.label, coordinate: { x: p.lat, y: p.lon } });
const section = (a: Place, b: Place, departure: number, arrival: number, category = "IC") => ({
  journey: { category, number: "1", operator: "SBB" },
  departure: { station: station(a), departure: time(departure) },
  arrival: { station: station(b), arrival: time(arrival) },
});

it("uses a conservative elapsed bound without imposing a walking cap", () => {
  // The parser admits track distance as low as 80% of geometry. Use that lower
  // distance, maximum modeled downhill riding speed, then the faster foot bound.
  assert.equal(minimumStreetAccessMinutes(10, 30, pace), 10 * .8 / 45 * 60);
  assert.equal(minimumStreetAccessMinutes(100, 30, pace), 30 + (80 - 22.5) / 4.5 * 60);
  assert.equal(minimumStreetAccessMinutes(100, 0, pace), 80 / 4.5 * 60);
  assert.equal(minimumStreetAccessMinutes(100, 30), 0, "Legacy provider timing keeps the existing acquisition policy");
  assert.equal(minimumStreetAccessMinutes(NaN, 30, pace), 0);
  for (const km of [.1, 10, 30, 100]) for (const bikeLimit of [0, 10, 30]) {
    const bound = minimumStreetAccessMinutes(km, bikeLimit, pace);
    for (const riding of [0, bikeLimit / 2, bikeLimit]) {
      const rideDistance = Math.min(km * .8, riding / 60 * 45);
      const elapsed = rideDistance / 45 * 60 + (km * .8 - rideDistance) / 4.5 * 60;
      assert.ok(bound <= elapsed + 1e-9, "No admissible split can beat the optimistic bound");
    }
  }
});

it("rules out the captured long approaches even with conservative distance and unlimited walking", () => {
  const ilanz = { lat: 46.77517, lon: 9.20821 };
  assert.ok(minimumStreetAccessMinutes(haversineKm(from, chur), 30, pace) > 303);
  assert.ok(minimumStreetAccessMinutes(haversineKm(from, ilanz), 30, pace) > 303);
  assert.ok(minimumStreetAccessMinutes(haversineKm(from, neighbor), 30, pace) < 10);
});

async function acquire(laterDeparture: boolean, arriveBy = false, directTransit = true) {
  const signal = new AbortController().signal, client = new CyclingClient(signal);
  const events: string[] = [];
  client.route = async (a, b, ready) => {
    if (samePlace(a, b)) return zeroCycling(a, b);
    const key = cyclingKey(a, b), existing = client.routes.get(key);
    if (existing) return existing;
    const fromId = a.id ?? a.stopId, toId = b.id ?? b.stopId;
    events.push(`cycle:${fromId}:${toId}`);
    // Retain physical plausibility on the distant approach while allowing the
    // explicitly late service to be reached by a long mostly-pushing link.
    const short = fromId === near.stopId && toId === to.stopId;
    const originNeighbor = fromId === from.stopId && toId === neighbor.stopId;
    const longOrigin = fromId === from.stopId && toId === chur.stopId;
    const minutes = short ? 5 : originNeighbor ? 3 : longOrigin ? 1100 : 45;
    const ridingMinutes = longOrigin ? 30 : minutes;
    const route = { ...zeroCycling(a, b), minutes, ridingSeconds: ridingMinutes * 60,
      pushingSeconds: (minutes - ridingMinutes) * 60, distanceKm: haversineKm(a, b) };
    client.routes.set(key, route); ready?.(route); return route;
  };
  const options: Options = { ...DEFAULT_OPTIONS, cyclingPace: pace,
    bicycleScope: "allow-uncertain", maxBikeMinutes: 30, maxAccessMinutes: 30, maxEgressMinutes: 30,
    maxWalkingMinutes: "unlimited", ...(arriveBy ? { arriveBy: time(1430) } : {}) };
  const result = await plan(from, to, "baseline", options, signal, () => {}, () => {}, {
    start, gapMs: 0, cyclingClient: client,
    cyclingFetcher: async () => new Response("no track found", { status: 400 }),
    fetcher: async input => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("locations")) return Response.json({ stations: laterDeparture && Number(url.searchParams.get("x")) > 47
        ? [{ ...station(neighbor), icon: "bus" }] : [] });
      if (!url.pathname.endsWith("connections")) return Response.json({});
      const origin = url.searchParams.get("from"), destination = url.searchParams.get("to");
      events.push(`query:${origin}:${destination}`);
      if (origin === neighbor.stopId) return Response.json({ connections: [{ sections: [section(chur, to, 1200, 1250, "B")] }] });
      if (destination === chur.stopId) return Response.json({ connections: [{ sections: [section(from, chur, 10, 60)] }] });
      return Response.json({ connections: [
        ...directTransit ? [{ sections: [section(from, chur, 10, 60), section(chur, to, 70, 100, "B")] }] : [],
        { sections: [section(from, chur, 10, 60), section(chur, near, 70, 90, "B")] },
      ] });
    },
  });
  return { result, events, options };
}

it("checks the observed short finish before rail probes and defers approaches that miss every acquired departure", async () => {
  const { result, events, options } = await acquire(false);
  const finish = events.indexOf(`cycle:${near.stopId}:${to.stopId}`), rail = events.indexOf(`query:${from.stopId}:${chur.stopId}`);
  assert.ok(finish >= 0 && rail > finish, "The short observed finish must not wait behind an optional rail request");
  assert.ok(!events.includes(`cycle:${from.stopId}:${chur.stopId}`), "A long pushing allowance does not make an early train catchable");
  assert.ok(result.baseline.journeys.some(j => j.destinationStation.id === near.stopId));
  assert.equal(Math.min(...result.baseline.journeys.map(j => +journeyClock(j).arrival)), +new Date(time(95)), "End-to-end arrival includes the final five-minute ride");
  // Re-solve the identical acquired timetable with the deferred approach added.
  // It misses all current vehicles, so no retained journey or recommendation
  // may depend on acquiring it now. This tests ranking through the real solver.
  const routes = new Map(result.network.cycling), station = result.network.stops.get(chur.stopId!)!;
  routes.set(cyclingKey(from, station), { ...zeroCycling(from, station), minutes: 1100, ridingSeconds: 30 * 60,
    pushingSeconds: 1070 * 60, distanceKm: haversineKm(from, station) });
  const withDeferred = solve({ ...result.network, cycling: routes }, from, to, start, options, "baseline");
  assert.deepEqual(withDeferred.journeys.map(j => j.id).sort(), result.baseline.journeys.map(j => j.id).sort());
  const recommendations = (journeys: typeof withDeferred.journeys) => categorize(journeys, options)
    .map(p => ({ id: p.journey.id, categories: p.categories, extraMinutes: p.extraMinutes }));
  assert.deepEqual(recommendations(withDeferred.journeys), recommendations(result.baseline.journeys));
});

it("does not spend another destination check before rail probes after the existing readiness pass", async () => {
  const { result, events } = await acquire(false, false, false);
  const rail = events.indexOf(`query:${from.stopId}:${chur.stopId}`);
  const priorCyclingChecks = events.slice(0, rail).filter(event => event.startsWith("cycle:"));
  assert.ok(rail >= 0);
  assert.deepEqual(priorCyclingChecks, [`cycle:${near.stopId}:${to.stopId}`], "One readiness check must not become two before a useful rail exit");
  assert.ok(result.baseline.journeys.some(j => j.destinationStation.id === near.stopId));
});

it("reconsiders a deferred origin link after a later query adds a catchable departure", async () => {
  const { result, events } = await acquire(true);
  const late = events.indexOf(`query:${neighbor.stopId}:${to.stopId}`), approach = events.indexOf(`cycle:${from.stopId}:${chur.stopId}`);
  assert.ok(late >= 0, "Complete neighboring-stop discovery still runs");
  assert.ok(approach > late, "Deferral must be recomputed when the acquired timetable expands");
  assert.ok(result.network.cycling?.get(cyclingKey(from, chur)), "The deferred link must not enter a failed-link cache");
});

it("keeps arrival-query origin acquisition on its existing conservative path", async () => {
  const { events } = await acquire(false, true);
  assert.ok(events.includes(`cycle:${from.stopId}:${chur.stopId}`));
});
