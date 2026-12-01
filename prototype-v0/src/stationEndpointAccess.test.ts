import assert from "node:assert/strict";
import { it } from "node:test";
import { connectCyclingEndpoints, EndpointApproachError, verifyCyclingEndpoints } from "./endpointWalking.ts";
import { cachedCycling, cyclingEffort, cyclingKey, parseCyclingRoute } from "./cycling.ts";
import { CyclingClient } from "./cyclingClient.ts";
import { endpointCoordinateTolerance } from "./endpointAccess.ts";
import { bicycleActionLinkChecked, cyclingChoices, DEFAULT_OPTIONS, emptyNetwork } from "./model.ts";
import { haversineKm, type Point } from "./routing.ts";
import { navigationTrip, type NavigationInput } from "./navigation.ts";
import { emptyJourneyLibrary, saveJourney, validateSavedTrip } from "./savedJourneys.ts";

const a = { lat: 47, lon: 8 }, b = { lat: 47.02, lon: 8 };
const offset = (p: Point, metres: number) => ({ ...p, lat: p.lat + metres / 6371000 * 180 / Math.PI });
const station = (p: Point) => ({ ...p, stopId: "8503000", label: "Transit stop" });
const noFoot = async () => { throw new EndpointApproachError(); };
function geometry(x: Point, y: Point) {
  return { features: [{ geometry: { type: "LineString", coordinates: [[x.lon, x.lat], [y.lon, y.lat]] },
    properties: { "track-length": haversineKm(x, y) * 1000, "total-time": 600 } }] };
}
function foot(x: Point, y: Point) {
  return { code: "Ok", routes: [{ distance: haversineKm(x, y) * 1000, duration: 120,
    geometry: { type: "LineString", coordinates: [[x.lon, x.lat], [y.lon, y.lat]] }, legs: [{ steps: [{ mode: "walking" }] }] }] };
}

it("retains the recorded 23.15 m Zürich HB coordinate gap as explicit approximate walking access", async () => {
  // Exact selected stop and returned BRouter anchor from the29Nov2026 capture;
  // the short onward geometry isolates endpoint handling from the151km route.
  const from = { lat: 47.3781762, lon: 8.54021154, label: "Zürich HB", stopId: "8503000", kind: "train" };
  const anchor = { lat: 47.37837, lon: 8.540324 }, to = offset(anchor, 400);
  const route = await connectCyclingEndpoints(geometry(anchor, to), from, to, undefined, noFoot);
  assert.ok(Math.abs(route.startGapM - 23.1536) < .001);
  assert.equal(route.from, from); assert.equal(route.to, to);
  assert.equal(route.endpointWalking, undefined, "Do not invent a mapped entrance");
  assert.equal(route.approximateStationAccess?.start, route.startGapM);
  assert.equal(route.connectorMinutes, route.startGapM / 1000 / 4 * 60);
  assert.equal(cyclingEffort(route).bike, 10); assert.equal(cyclingEffort(route).walk, 1);
  assert.equal(route.points[0].lat, anchor.lat, "Keep the provider geometry, not an invented straight path");
});

it("keeps20m for pins and30m for Swiss transit coordinates, including exact boundaries", async () => {
  await connectCyclingEndpoints(geometry(a, b), offset(a, -20), b, undefined, noFoot);
  await assert.rejects(connectCyclingEndpoints(geometry(a, b), offset(a, -20.01), b, undefined, noFoot));
  const accepted = await connectCyclingEndpoints(geometry(a, b), station(offset(a, -30)), b, undefined, noFoot);
  assert.ok(Math.abs(accepted.approximateStationAccess!.start! - 30) < 1e-6);
  await assert.rejects(connectCyclingEndpoints(geometry(a, b), station(offset(a, -30.01)), b, undefined, noFoot));
  assert.equal(endpointCoordinateTolerance({ ...a, id: "ch:1:sloid:3000", name: "Zürich HB" }), 30);
  for (const point of [
    { ...a, id: "facility-123", name: "Bicycle rack" },
    { ...a, id: "8503000" },
    { ...station(a), bicycleAction: "collect" },
    { ...station(a), bicyclePickup: true },
    { ...station(a), visit: {} },
    { ...station(a), source: "photon" },
  ]) assert.equal(endpointCoordinateTolerance(point), 20);
});

it("applies the same explicit station uncertainty at either end without relaxing fixed bicycle custody", async () => {
  const from = station(offset(a, -25)), to = { ...station(offset(b, 26)), stopId: "8509786" };
  const route = await connectCyclingEndpoints(geometry(a, b), from, to, undefined, noFoot);
  assert.ok(Math.abs(route.approximateStationAccess!.start! - 25) < 1e-6);
  assert.ok(Math.abs(route.approximateStationAccess!.end! - 26) < 1e-6);
  assert.ok(Math.abs(route.connectorMinutes - 51 / 1000 / 4 * 60) < 1e-6);
  assert.equal(bicycleActionLinkChecked(route, { ...from, bicycleAction: "collect" }, to), false);
  await assert.rejects(connectCyclingEndpoints(geometry(a, b), { ...from, bicycleAction: "collect" }, to, undefined, noFoot));
});

it("requires a directed mapped path above30m and keeps20m at its cycling anchor", async () => {
  const from = station(offset(a, -100));
  const route = await connectCyclingEndpoints(geometry(a, b), from, b, undefined,
    async () => foot(offset(from, 25), a));
  assert.ok(route.endpointWalking?.start);
  assert.ok(Math.abs(route.approximateStationAccess!.start! - 25) < 1e-6);
  assert.equal(route.connectorMinutes, route.endpointWalking.start.minutes, "Residual walking is already included by the foot parser");
  await assert.rejects(connectCyclingEndpoints(geometry(a, b), from, b, undefined,
    async () => foot(offset(from, 31), a)));
  await assert.rejects(connectCyclingEndpoints(geometry(a, b), from, b, undefined,
    async () => foot(from, offset(a, -25))), "Station tolerance must not apply to the cycling-path anchor");
  const to = { ...station(offset(b, 100)), stopId: "8509786" };
  const end = await connectCyclingEndpoints(geometry(a, b), a, to, undefined,
    async () => foot(b, offset(to, -25)));
  assert.ok(Math.abs(end.approximateStationAccess!.end! - 25) < 1e-6);
  await assert.rejects(connectCyclingEndpoints(geometry(a, b), a, to, undefined,
    async () => foot(offset(b, 25), to)));
});

it("does not turn a blocked cycling path into a station-access exception", async () => {
  const core = { ...parseCyclingRoute(geometry(a, b), a, b), blocked: true };
  const route = await verifyCyclingEndpoints(core, station(offset(a, -25)), b, noFoot);
  assert.equal(route, core); assert.equal(route.blocked, true); assert.equal(route.approximateStationAccess, undefined);
});

it("guards exact, identity-alias and alternative-route lookups against station-to-pin reuse", async () => {
  const from = station(offset(a, -25)), pin = { lat: from.lat, lon: from.lon };
  const route = await connectCyclingEndpoints(geometry(a, b), from, b, undefined, noFoot);
  const key = cyclingKey(from, b), routes = new Map([[key, route]]);
  assert.equal(cachedCycling(routes, from, b), route);
  assert.equal(cachedCycling(routes, pin, b), null);
  assert.equal(cachedCycling(routes, station(offset(a, -40)), b), null, "Stop identity cannot move the accepted access beyond30m");
  const network = { ...emptyNetwork(), cycling: routes, cyclingVariants: new Map([[key, [route]]]) };
  assert.equal(cyclingChoices(network, pin, b)[0].minutes, Infinity);
  assert.equal(cyclingChoices(network, { ...from, bicycleAction: "collect" }, b)[0].minutes, Infinity);
});

it("separates station, pin and fixed-bicycle eligibility in local and shared caches", async () => {
  const anchor = offset(a, 1000), to = offset(b, 1000), from = station(offset(anchor, -25));
  let calls = 0;
  const fetcher = async () => { calls++; return Response.json(geometry(anchor, to)); };
  const first = new CyclingClient(new AbortController().signal, fetcher, 0, true, null);
  const route = await first.route(from, to); assert.ok(route);
  assert.equal(await first.route({ lat: from.lat, lon: from.lon }, to), null);
  assert.equal(await first.route(from, to), route, "A failed pin must not erase a station link");
  const second = new CyclingClient(new AbortController().signal, fetcher, 0, true, null);
  assert.equal(await second.route({ ...from, bicyclePickup: true }, to), null);
  assert.equal(await second.route(from, to), route, "A negative pin cache must not suppress a station-coordinate request");
  assert.equal(calls, 3, "Shared station cache avoids a refetch only for eligible endpoints");
});

it("does not share an in-flight station result with an ordinary pin at identical coordinates", async () => {
  const anchor = offset(a, 2000), to = offset(b, 2000), from = station(offset(anchor, -25));
  let release!: () => void, calls = 0;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const client = new CyclingClient(new AbortController().signal, async () => {
    calls++; await gate; return Response.json(geometry(anchor, to));
  }, 0, false, null);
  const first = client.route(from, to), second = client.route({ lat: from.lat, lon: from.lon }, to);
  release();
  assert.ok(await first); assert.equal(await second, null); assert.equal(calls, 2);
});

it("does not cross30m through rounded shared-cache keys", async () => {
  const anchor = { lat: 48, lon: 8 }, to = offset(anchor, 2000);
  const inside = station(offset(anchor, -29.99)), outside = station(offset(anchor, -30.01));
  assert.equal(cyclingKey(inside, to), cyclingKey(outside, to), "Regression deliberately collides at six decimals");
  let calls = 0;
  const fetcher = async () => { calls++; return Response.json(geometry(anchor, to)); };
  assert.ok(await new CyclingClient(new AbortController().signal, fetcher, 0, true, null).route(inside, to));
  assert.equal(await new CyclingClient(new AbortController().signal, fetcher, 0, true, null).route(outside, to), null);
  assert.equal(calls, 2);
});

it("does not share negative or in-flight checks across a rounded30m boundary", async () => {
  for (const pending of [false, true]) {
    const anchor = { lat: pending ? 48.2 : 48.1, lon: 8 }, to = offset(anchor, 2000);
    const inside = station(offset(anchor, -29.99)), outside = station(offset(anchor, -30.01));
    assert.equal(cyclingKey(inside, to), cyclingKey(outside, to));
    let calls = 0, release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const client = new CyclingClient(new AbortController().signal, async () => {
      calls++; if (pending) await gate; return Response.json(geometry(anchor, to));
    }, 0, false, null);
    if (pending) {
      const first = client.route(inside, to), second = client.route(outside, to);
      release(); assert.ok(await first); assert.equal(await second, null);
    } else {
      assert.equal(await client.route(outside, to), null);
      assert.ok(await client.route(inside, to));
    }
    assert.equal(calls, 2);
  }
});

it("preserves station uncertainty and walking time through saving and navigation", async () => {
  const from = station(offset(a, -25)), to = { ...b, label: "Finish" };
  const route = await connectCyclingEndpoints(geometry(a, b), from, to, undefined, noFoot);
  const start = new Date("2026-11-29T09:22:00Z");
  const input: NavigationInput = { key: "station-access", journey: null, cycling: { routes: [route], minutes: route.minutes,
    distanceKm: route.distanceKm, arrival: new Date(+start + route.minutes * 60000) }, origin: from, destination: to,
    start, waypoints: [], mode: "baseline", options: { ...DEFAULT_OPTIONS } };
  const restored = saveJourney(emptyJourneyLibrary(), input, 0, "Station access", "station", start).journeys[0].trip;
  assert.deepEqual(restored.cycling!.routes![0].approximateStationAccess, route.approximateStationAccess);
  const stage = navigationTrip(restored).stages[0];
  assert.equal(stage.minutes, 11); assert.equal(stage.ridingMinutes, 10);
  assert.equal(restored.cycling!.routes![0].connectorMinutes, route.connectorMinutes);
  assert.equal(stage.approximateStationAccessMetres, route.approximateStationAccess!.start);
  restored.cycling!.routes![0].approximateStationAccess!.start = 31;
  assert.throws(() => validateSavedTrip(restored), /Invalid saved station access/);
});

it("checks unflagged cached endpoints when the same stop moves beyond30m", async () => {
  for (const side of ["start", "end"] as const) {
    const from = station(offset(a, -19)), to = { ...station(offset(b, 19)), stopId: "8509786" };
    const route = await connectCyclingEndpoints(geometry(a, b), from, to, undefined, noFoot);
    assert.equal(route.approximateStationAccess, undefined);
    const routes = new Map([[cyclingKey(from, to), route]]);
    const movedFrom = side === "start" ? { ...from, ...offset(a, -40) } : from;
    const movedTo = side === "end" ? { ...to, ...offset(b, 40) } : to;
    assert.equal(cachedCycling(routes, movedFrom, movedTo), null, side);
    const network = { ...emptyNetwork(), cycling: routes, cyclingVariants: new Map([[cyclingKey(movedFrom, movedTo), [route]]]) };
    assert.equal(cyclingChoices(network, movedFrom, movedTo)[0].minutes, Infinity, "Variant lookup must validate both ends too");
  }
});

it("checks an unflagged endpoint even when the opposite endpoint is already approximate", async () => {
  const from = station(offset(a, -25)), to = { ...station(offset(b, 19)), stopId: "8509786" };
  const route = await connectCyclingEndpoints(geometry(a, b), from, to, undefined, noFoot);
  assert.ok(route.approximateStationAccess?.start); assert.equal(route.approximateStationAccess?.end, undefined);
  assert.equal(cachedCycling(new Map([[cyclingKey(from, to), route]]), from, { ...to, ...offset(b, 40) }), null);
});

it("rebases direct identity aliases across20m with updated warning and walking time", async () => {
  const from = station(offset(a, -19));
  let calls = 0;
  const client = new CyclingClient(new AbortController().signal, async () => { calls++; return Response.json(geometry(a, b)); }, 0, false, null);
  const original = await client.route(from, b); assert.ok(original);
  const moved = { ...from, ...offset(a, -25) }, route = await client.route(moved, b); assert.ok(route);
  assert.equal(calls, 1); assert.equal(route.points, original.points);
  assert.equal(route.from, moved); assert.ok(Math.abs(route.startGapM - 25) < 1e-6);
  assert.ok(Math.abs(route.approximateStationAccess!.start! - 25) < 1e-6);
  assert.ok(Math.abs(route.connectorMinutes - 25 / 1000 / 4 * 60) < 1e-6);
  assert.equal(original.approximateStationAccess, undefined, "Do not mutate a previously published route");
  assert.equal(await client.route({ ...moved, ...offset(a, -40) }, b), null);
  assert.equal(calls, 2, "Out-of-tolerance aliases require their own provider check");
});

it("requires revalidation for moved mapped-foot endpoints in either direction", async () => {
  for (const side of ["start", "end"] as const) {
    const from = side === "start" ? station(offset(a, -100)) : a;
    const to = side === "end" ? { ...station(offset(b, 100)), stopId: "8509786" } : b;
    const route = await connectCyclingEndpoints(geometry(a, b), from, to, undefined,
      async () => side === "start" ? foot(offset(from, 19), a) : foot(b, offset(to, -19)));
    const routes = new Map([[cyclingKey(from, to), route]]);
    assert.equal(cachedCycling(routes, from, to), route);
    assert.equal(cachedCycling(routes, side === "start" ? offset(from, -21) : from, side === "end" ? offset(to, 21) : to), null);
    assert.equal(cachedCycling(routes, side === "start" ? offset(from, -1) : from, side === "end" ? offset(to, 1) : to), null,
      "Do not rebase rounded pedestrian durations without their movement breakdown");
  }
});
