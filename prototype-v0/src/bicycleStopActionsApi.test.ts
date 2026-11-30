import assert from "node:assert/strict";
import { it } from "node:test";
import { plan } from "./api.ts";
import { cyclingKey, zeroCycling } from "./cycling.ts";
import { CyclingClient } from "./cyclingClient.ts";
import { DEFAULT_FARE_PROFILE, fareSummary } from "./fares.ts";
import { DEFAULT_OPTIONS, type Options } from "./model.ts";
import { navigationReplan, navigationTrip, remainingNavigationStops } from "./navigation.ts";
import { OjpClient } from "./ojpClient.ts";
import type { Place, Point } from "./routing.ts";
import { emptyJourneyLibrary, saveJourney } from "./savedJourneys.ts";
import { WalkingClient, zeroWalking } from "./walking.ts";
import { canFollowWithBicycle } from "./bicycleContinuity.ts";

const start = new Date("2026-11-26T08:00:00Z");
const at = (minutes: number) => new Date(+start + minutes * 60_000);
const home: Place = { label: "Home", lat: 47.30, lon: 8.40 };
const a = { id: "A", name: "Leave stop", lat: 47.301, lon: 8.40 };
const b = { id: "B", name: "Passenger arrival", lat: 47.305, lon: 8.41 };
const pickup: Place = { label: "Stored bike", lat: 47.3054, lon: 8.4105, bicycleAction: "collect" };
const c = { id: "C", name: "Bike boarding", lat: 47.307, lon: 8.414 };
const d = { id: "D", name: "Bike arrival", lat: 47.330, lon: 8.43 };
const destination: Place = { label: "Office", lat: 47.331, lon: 8.432 };
const leave: Place = { label: a.name, lat: a.lat, lon: a.lon, bicycleAction: "park" };

function clients(signal: AbortSignal) {
  const cycling = new CyclingClient(signal, async () => Response.json({ features: [] }), 0, false, null);
  const walking = new WalkingClient(signal, async () => Response.json({ code: "NoRoute" }));
  const bike = (from: Point, to: Point, minutes: number) => cycling.routes.set(cyclingKey(from, to), {
    ...zeroCycling(from, to), minutes, ridingSeconds: minutes * 60, distanceKm: minutes / 4,
    points: [from, to].map((point, index) => ({ ...point, distanceM: index * minutes * 250, elevationM: 400 })),
  });
  const walk = (from: Point, to: Point, minutes: number) => walking.routes.set(cyclingKey(from, to), {
    ...zeroWalking(from, to), minutes, distanceKm: minutes * .075,
    points: [from, to].map((point, index) => ({ ...point, distanceM: index * minutes * 75, elevationM: null })),
  });
  return { cycling, walking, bike, walk };
}

for (const arriveBy of [false, true]) it(`acquires leave -> passenger bus -> pickup -> bicycle train (${arriveBy ? "arrive by" : "depart at"})`, async () => {
  const signal = new AbortController().signal;
  const { cycling, walking, bike, walk } = clients(signal);
  bike(home, leave, 5); walk(b, pickup, 3); walk(pickup, b, 3);
  bike(pickup, c, 4); bike(d, destination, 5);
  const options: Options = { ...DEFAULT_OPTIONS, bicycleAtOrigin: true, takeBikeOnTransit: true,
    bicycleScope: "confirmed", maxBikeMinutes: 20, maxWalkingMinutes: 10,
    maxAccessMinutes: 15, maxEgressMinutes: 15, maxBoardings: 2,
    ...(arriveBy ? { arriveBy: at(45).toISOString() } : {}) };
  const queries: { from: { id: string }; to: { id: string }; departure: string; arriveBy?: boolean }[] = [];
  const ojp = new OjpClient(signal, async (_url, init) => {
    const q = JSON.parse(String(init!.body)); queries.push(q);
    const passenger = q.from.id === a.id && q.to.id === b.id;
    const withBike = q.from.id === c.id && q.to.id === d.id;
    const from = passenger ? a : c, to = passenger ? b : d;
    const departure = passenger ? at(10) : at(30), arrival = passenger ? at(20) : at(40);
    const fits = q.arriveBy ? +arrival <= Date.parse(q.departure) : +departure >= Date.parse(q.departure);
    const service = passenger ? "Passenger-only bus" : "Bike-compatible train";
    return Response.json({ legs: (passenger || withBike) && fits ? [{ from, to, mode: "transit",
      departure: departure.toISOString(), arrival: arrival.toISOString(), service, serviceName: null,
      direction: null, departurePlatform: null, arrivalPlatform: null, operator: "Fixture operator",
      bicycleEvidence: { permission: passenger ? "prohibited" : "allowed", fromId: from.id, toId: to.id,
        departure: departure.toISOString(), operator: "Fixture operator", service, conditions: [],
        prerequisites: { bikeTicket: "required", bikeReservation: "required" },
        source: { title: "Fixture", url: "https://example.com", checked: "2026-11-26" } },
    }] : [], warnings: [], checked: start.toISOString() });
  });
  const session = await plan(home, destination, "baseline", options, signal, () => {}, () => {}, {
    start, gapMs: 0, waypoints: [leave, pickup], cyclingClient: cycling, walkingClient: walking, ojpClient: ojp,
    cyclingFetcher: async () => Response.json({ features: [] }),
    fetcher: async input => {
      const latitude = Number(new URL(String(input)).searchParams.get("x"));
      const stops = latitude < 47.304 ? [a] : latitude > 47.32 ? [d] : [b, c];
      return Response.json({ stations: stops.map(s => ({ id: s.id, name: s.name, coordinate: { x: s.lat, y: s.lon } })) });
    },
  });
  const journey = session.baseline.journeys[0];
  assert.ok(journey, "Both actions must be acquired in order under the same journey budget");
  assert.deepEqual(journey.transitLegs.filter(l => l.bicycleAction).map(l => l.bicycleAction), ["park", "collect"]);
  assert.deepEqual(journey.transitLegs.filter(l => l.mode === "transit").map(l => l.bicycleOnBoard), [false, true]);
  assert.equal(+journey.arrival, +at(45));
  assert.equal(session.cyclingComparison, null, "A bike-only reference cannot skip the leave and collection");
  assert.equal(fareSummary(journey.transitLegs, DEFAULT_FARE_PROFILE).required, 1);
  assert.equal(fareSummary(journey.transitLegs, DEFAULT_FARE_PROFILE).prohibited, false);
  assert.ok(queries.some(q => q.from.id === c.id && q.to.id === d.id));
  const snapshot = saveJourney(emptyJourneyLibrary(), { key: "actions", journey, cycling: null,
    origin: home, destination, start, options, waypoints: [leave, pickup], mode: "baseline" }, 0, "Bicycle stops", "actions", start).journeys[0].trip;
  assert.deepEqual(snapshot.waypoints.map(p => p.bicycleAction), ["park", "collect"]);
  const trip = navigationTrip(snapshot), parked = trip.stages.findIndex(s => s.leg?.bicycleAction === "park");
  const before = navigationReplan(trip, parked, false, null, { ...leave, timestamp: +at(5), accuracy: 5 }, +at(5));
  assert.equal(before.options.bicycleAtOrigin, true, "Arrival at the stop does not confirm leaving the bike");
  const after = navigationReplan(trip, parked + 1, false, null, { ...leave, timestamp: +at(5), accuracy: 5 }, +at(5));
  assert.equal(after.options.bicycleAtOrigin, false);
  assert.deepEqual(after.waypoints.map(p => p.bicycleAction), ["collect"]);
  assert.deepEqual(remainingNavigationStops(trip, parked).map(p => p.bicycleAction), ["park", "collect"]);
});

it("keeps a no-bike journey passenger-only without inventing a pickup", async () => {
  const signal = new AbortController().signal, { cycling, walking, walk } = clients(signal);
  walk(home, a, 2); walk(b, pickup, 3);
  const options = { ...DEFAULT_OPTIONS, bicycleAtOrigin: false, bicycleScope: "confirmed" as const, maxWalkingMinutes: 10 };
  const session = await plan(home, { ...pickup, bicycleAction: undefined }, "baseline", options, signal, () => {}, () => {}, {
    start, gapMs: 0, cyclingClient: cycling, walkingClient: walking,
    fetcher: async input => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("locations")) {
        const point = Number(url.searchParams.get("x")) < 47.304 ? a : b;
        return Response.json({ stations: [{ id: point.id, name: point.name, coordinate: { x: point.lat, y: point.lon } }] });
      }
      return Response.json({ connections: [{ sections: [{ departure: { station: { id: a.id, name: a.name, coordinate: { x: a.lat, y: a.lon } }, departure: at(10).toISOString() },
        arrival: { station: { id: b.id, name: b.name, coordinate: { x: b.lat, y: b.lon } }, arrival: at(20).toISOString() },
        journey: { name: "Passenger service", category: "B", number: "1", operator: "Fixture" } }] }] });
    },
  });
  const journey = session.baseline.journeys[0];
  assert.ok(journey);
  assert.ok(journey.transitLegs.filter(l => l.mode === "transit").every(l => l.bicycleOnBoard === false));
  assert.ok(journey.transitLegs.every(l => !l.bicycleAction && l.mode !== "bike"));
  assert.equal(session.cyclingComparison, null);
  assert.equal(fareSummary(journey.transitLegs, DEFAULT_FARE_PROFILE).bikeChf, 0);
});

it("restores separate collect and leave visits at the same facility without repeating completed dwell", async () => {
  const signal = new AbortController().signal, { cycling, walking, bike, walk } = clients(signal);
  const rack = { label: "Bicycle rack", lat: a.lat, lon: a.lon };
  const middle = { label: "Visit", lat: c.lat, lon: c.lon };
  const collect: Place = { ...rack, bicycleAction: "collect", visit: { ...rack, name: rack.label, id: "parking:1", category: "parking", minutes: 1 } };
  const park: Place = { ...rack, bicycleAction: "park", visit: { ...collect.visit!, minutes: 2 } };
  walk(home, rack, 2); bike(rack, middle, 3); bike(middle, rack, 3); walk(rack, destination, 2);
  const options = { ...DEFAULT_OPTIONS, bicycleAtOrigin: false, maxBoardings: 0, maxBikeMinutes: 10, maxWalkingMinutes: 60 };
  const session = await plan(home, destination, "baseline", options, signal, () => {}, () => {}, {
    start, gapMs: 0, waypoints: [collect, middle, park], cyclingClient: cycling, walkingClient: walking,
    fetcher: async () => { throw new Error("A zero-boarding journey must not query transit"); },
  });
  const journey = session.baseline.journeys[0]; assert.ok(journey); assert.equal(journey.totalMinutes, 13);
  const input = { key: "repeat-rack", journey, cycling: null, origin: home, destination, waypoints: [collect, middle, park], options, mode: "baseline" as const, start };
  const trip = navigationTrip(saveJourney(emptyJourneyLibrary(), input, 0, "Return to rack", "rack", start).journeys[0].trip);
  assert.equal(canFollowWithBicycle(trip, null), true);
  assert.deepEqual(remainingNavigationStops(trip, 0).map(p => [p.bicycleAction, p.visit?.minutes]), [["collect", 1], [undefined, undefined], ["park", 2]]);
  const collectIndex = trip.stages.findIndex(s => s.leg?.bicycleAction === "collect");
  const parkIndex = trip.stages.findIndex(s => s.leg?.bicycleAction === "park");
  assert.deepEqual(remainingNavigationStops(trip, collectIndex).map(p => [p.bicycleAction, p.visit?.minutes]), [["collect", 0], [undefined, undefined], ["park", 2]]);
  assert.deepEqual(remainingNavigationStops(trip, parkIndex).map(p => [p.bicycleAction, p.visit?.minutes]), [["park", 0]]);
  assert.deepEqual(remainingNavigationStops(trip, parkIndex + 1), []);
});

for (const arriveBy of [false, true]) it(`walks with the retained bicycle after cycling is finished (${arriveBy ? "arrive by" : "depart at"})`, async () => {
  const signal = new AbortController().signal, { cycling, walking, bike, walk } = clients(signal);
  bike(home, destination, 5); walk(home, destination, 12);
  const options = { ...DEFAULT_OPTIONS, bicycleAtOrigin: true, cyclingFinished: true, cyclingPosition: "start-only" as const,
    maxBoardings: 0, maxWalkingMinutes: 60, ...(arriveBy ? { arriveBy: at(20).toISOString() } : {}) };
  const session = await plan(home, destination, "baseline", options, signal, () => {}, () => {}, {
    start, gapMs: 0, cyclingClient: cycling, walkingClient: walking,
    fetcher: async () => { throw new Error("No transit acquisition is needed"); },
  });
  const journey = session.baseline.journeys[0]; assert.ok(journey);
  assert.equal(journey.totalMinutes, 12); assert.equal(+journey.startTime, +at(arriveBy ? 8 : 0));
  assert.ok(journey.transitLegs.every(l => l.mode === "walk" && l.bicycleWithTraveller === true));
  const input = { key: "walking-with-bike", journey, cycling: null, origin: home, destination, waypoints: [], options, mode: "baseline" as const, start };
  assert.equal(canFollowWithBicycle(input, null), true);
  assert.equal(canFollowWithBicycle(input, { place: leave, parkedAt: start }), false,
    "Pushing a bicycle still requires it to be with the traveller");
  assert.equal(session.cyclingComparison, null);
  const oldReference = { routes: [cycling.routes.get(cyclingKey(home, destination))!], minutes: 5, distanceKm: 1.25, arrival: at(5) };
  const reused = await plan(home, destination, "baseline", options, signal, () => {}, () => {}, {
    start, gapMs: 0, previous: { ...session, cyclingComparison: oldReference },
  });
  assert.equal(reused.cyclingComparison, null, "Reusing a previous session must not revive the completed cycling phase");
  assert.ok(reused.baseline.journeys.every(j => j.transitLegs.every(l => l.mode !== "bike")));
});
