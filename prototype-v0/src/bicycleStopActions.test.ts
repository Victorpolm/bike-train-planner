import assert from "node:assert/strict";
import { it } from "node:test";
import { bicyclePossessionAtStages, hasOriginBicycle, planningWaypoints, requiresBicyclePickup } from "./bicycleAvailability.ts";
import { cyclingKey, parseCyclingRoute, zeroCycling, type CyclingRoute } from "./cycling.ts";
import { verifyCyclingEndpoints } from "./endpointWalking.ts";
import { DEFAULT_FARE_PROFILE, fareSummary } from "./fares.ts";
import { reservationMetrics } from "./journeyObjectives.ts";
import { arrivalDepartureSeeds, cyclingTransferLimit, DEFAULT_OPTIONS, emptyNetwork, endpointCyclingLimit, endpointIsWalking,
  metrics, solve, validateOptions, type Network, type Options, type Stop } from "./model.ts";
import { haversineKm, type Place, type Point, type TransitLeg } from "./routing.ts";
import { parseWalkingRoute, zeroWalking } from "./walking.ts";
import { solveWaypoints } from "./waypoints.ts";

const start = new Date("2026-11-26T08:00:00Z"), at = (m: number) => new Date(+start + m * 60_000);
const place = (i: number, label = `Place ${i}`): Place => ({ label, lat: 47 + i * .001, lon: 8 });
const station = (i: number): Stop => ({ id: `S${i}`, name: `Station ${i}`, ...place(i) });
const action = (i: number, bicycleAction: "park" | "collect"): Place => ({ ...place(i), bicycleAction });
const options: Options = { ...DEFAULT_OPTIONS, bicycleScope: "confirmed", objectives: ["fastest"],
  maxBikeMinutes: 30, maxWalkingMinutes: 15, maxAccessMinutes: 30, maxEgressMinutes: 30, maxBoardings: 3 };
function network() {
  const n = emptyNetwork(); n.cycling = new Map(); n.walking = new Map(); return n;
}
function footData(from: Point, to: Point, minutes: number) {
  return { code: "Ok", routes: [{ duration: minutes * 60, distance: haversineKm(from, to) * 1000,
    geometry: { type: "LineString", coordinates: [[from.lon, from.lat], [to.lon, to.lat]] },
    legs: [{ steps: [{ mode: "walking" }] }] }] };
}
function walk(n: Network, from: Point, to: Point, minutes = 2) {
  const route = parseWalkingRoute(footData(from, to, minutes), from, to);
  n.walking!.set(cyclingKey(from, to), route); return route;
}
function bike(n: Network, from: Point, to: Point, minutes = 2) {
  const route = parseCyclingRoute({ features: [{ geometry: { type: "LineString",
    coordinates: [[from.lon, from.lat, 400], [to.lon, to.lat, 400]] },
    properties: { "track-length": haversineKm(from, to) * 1000, "total-time": minutes * 60 } }] }, from, to);
  n.cycling!.set(cyclingKey(from, to), route); return route;
}
function transit(n: Network, from: Stop, to: Stop, departure: number, arrival: number, permission: "allowed" | "prohibited" | "unknown" = "allowed") {
  for (const stop of [from, to]) n.stops.set(stop.id, stop);
  const service = `${from.id}-${to.id}-${departure}`;
  const leg: TransitLeg = { mode: "transit", from: from.name, to: to.name, fromId: from.id, toId: to.id,
    fromPoint: from, toPoint: to, departure: at(departure), arrival: at(arrival), service, serviceName: null,
    operator: "Unreviewed fixture operator", category: "R", direction: null, departurePlatform: null, arrivalPlatform: null };
  leg.bicycleEvidence = { permission, fromId: from.id, toId: to.id, departure: leg.departure!.toISOString(),
    operator: leg.operator!, service, conditions: [], source: { title: "Synthetic service evidence", url: "https://example.com", checked: "2026-11-26" },
    prerequisites: { bikeTicket: "required", bikeReservation: "required" } };
  n.edges.set(service, { id: service, from: from.id, to: to.id, leg }); return leg;
}

it("keeps bicycle possession independent of placement and carriage preferences until an explicit action", () => {
  for (const cyclingPosition of ["anywhere", "start-only", "end-only"] as const) for (const takeBikeOnTransit of [false, true]) {
    const o = { ...options, cyclingPosition, takeBikeOnTransit };
    assert.equal(hasOriginBicycle(o), true); assert.equal(requiresBicyclePickup(o), false);
    assert.equal(hasOriginBicycle({ ...o, bicycleAtOrigin: false }), false);
    assert.deepEqual(bicyclePossessionAtStages([place(0), place(1), place(2)], o), [true, true, true]);
    assert.doesNotThrow(() => validateOptions(o));
  }
  const park = action(1, "park"), collect = action(1, "collect");
  assert.deepEqual(bicyclePossessionAtStages([place(0), park, collect, place(2)], options), [true, false, true, true]);
  assert.deepEqual(planningWaypoints([collect], { ...options, bicycleAtOrigin: false }), [collect]);
  assert.equal(planningWaypoints([{ ...park, stopId: "S1" }], options)[0].stopId, undefined);
  assert.equal(requiresBicyclePickup({ ...options, bicycleAtOrigin: false, bicyclePickup: place(1) }), true);
});

it("rejects impossible action sequences and actions at either endpoint before searching", () => {
  const n = network();
  for (const [points, o, error] of [
    [[place(0), action(1, "collect"), place(2)], options, /already have a bicycle/],
    [[place(0), action(1, "park"), place(2)], { ...options, bicycleAtOrigin: false }, /do not have a bicycle/],
    [[action(0, "collect"), place(2)], { ...options, bicycleAtOrigin: false }, /not the start or destination/],
    [[place(0), action(2, "park")], options, /not the start or destination/],
    [[place(0), action(1, "collect"), place(2)], { ...options, walkingOnly: true, takeBikeOnTransit: false, maxBikeMinutes: 0 }, /starting bicycle status/],
  ] as const) assert.throws(() => solveWaypoints(n, [...points], start, o, "baseline"), error);
});

it("keeps consecutive explicit actions at the same coordinates in their requested order", () => {
  const n = network(), origin = place(0), park = action(1, "park"), collect = action(1, "collect"), finish = place(2);
  bike(n, origin, park); bike(n, collect, finish);
  const j = solveWaypoints(n, [origin, park, collect, finish], start, { ...options, maxBoardings: 0 }, "baseline").journeys[0];
  assert.ok(j); assert.equal(j.totalMinutes, 4);
  assert.deepEqual(j.transitLegs.filter(l => l.bicycleAction).map(l => l.bicycleAction), ["park", "collect"]);
  assert.deepEqual(j.waypoints?.map(v => v.place.bicycleAction), ["park", "collect"]);
});

it("supports an ordinary passenger journey without a bike and never implicitly parks for boarding", () => {
  const n = network(), origin = place(0), a = station(1), b = station(4), finish = place(5);
  walk(n, origin, a); walk(n, b, finish); bike(n, origin, a); bike(n, b, finish);
  const train = transit(n, a, b, 10, 20, "prohibited");
  for (const arriveBy of [undefined, at(22).toISOString()]) for (const mode of ["baseline", "extended"] as const) {
    const o = { ...options, bicycleAtOrigin: false, arriveBy };
    const journeys = solve(n, origin, finish, start, o, mode).journeys;
    assert.ok(journeys.length);
    for (const j of journeys) {
      assert.ok(j.transitLegs.every(l => l.bicycleWithTraveller === false));
      assert.deepEqual(j.transitLegs.filter(l => l.mode === "transit").map(l => l.bicycleOnBoard), [false]);
      assert.equal(metrics(j).bike, 0); assert.equal(+j.arrival, +at(22));
    }
    train.bicycleEvidence!.permission = "allowed";
    assert.equal(solve(n, origin, finish, start, { ...options, takeBikeOnTransit: false, arriveBy }, mode).journeys.length, 0);
    assert.equal(solveWaypoints(n, [origin, { ...origin, label: "Ordinary stop" }, finish], start,
      { ...options, takeBikeOnTransit: false, arriveBy }, mode).journeys.length, 0);
    train.bicycleEvidence!.permission = "prohibited";
  }
});

it("collects before an ordinary stop and may carry the bicycle on later transport", () => {
  const n = network(), origin = place(0), collect = action(1, "collect"), via = place(2), a = station(3), b = station(7), finish = place(8);
  walk(n, origin, collect); bike(n, collect, via); bike(n, via, a); bike(n, b, finish); transit(n, a, b, 15, 30);
  const o = { ...options, bicycleAtOrigin: false, minBikeMinutes: 6, maxBikeMinutes: 6 };
  const journeys = solveWaypoints(n, [origin, collect, via, finish], start, o, "extended").journeys;
  assert.ok(journeys.length);
  for (const j of journeys) {
    assert.equal(j.transitLegs[0].bicycleWithTraveller, false);
    assert.deepEqual(j.transitLegs.filter(l => l.bicycleAction).map(l => l.bicycleAction), ["collect"]);
    assert.deepEqual(j.transitLegs.filter(l => l.mode === "transit").map(l => l.bicycleOnBoard), [true]);
    assert.deepEqual(j.waypoints?.map(v => v.place.label), [collect.label, via.label]);
    assert.equal(metrics(j).bike, 6);
  }
});

it("applies bicycle restrictions at each stage after explicit leave and pickup actions", () => {
  const n = network(), origin = place(0), park = action(1, "park"), a = station(2), b = station(6), collect = action(7, "collect"),
    c = station(8), d = station(12), finish = place(13);
  bike(n, origin, park); walk(n, park, a); walk(n, b, collect); bike(n, collect, c); bike(n, d, finish);
  transit(n, a, b, 10, 20, "prohibited"); const second = transit(n, c, d, 30, 40);
  const points = [origin, park, collect, finish];
  const journey = solveWaypoints(n, points, start, options, "baseline").journeys[0];
  assert.ok(journey);
  assert.deepEqual(journey.transitLegs.filter(l => l.bicycleAction).map(l => [l.bicycleAction, l.bicycleWithTraveller]), [["park", false], ["collect", true]]);
  assert.deepEqual(journey.transitLegs.filter(l => l.mode === "transit").map(l => l.bicycleOnBoard), [false, true]);
  assert.equal(solveWaypoints(n, points, start, { ...options, takeBikeOnTransit: false }, "baseline").journeys.length, 0);
  second.bicycleEvidence!.permission = "prohibited";
  assert.equal(solveWaypoints(n, points, start, options, "baseline").journeys.length, 0);
  second.bicycleEvidence!.permission = "unknown";
  assert.equal(solveWaypoints(n, points, start, options, "baseline").journeys.length, 0);
  assert.ok(solveWaypoints(n, points, start, { ...options, bicycleScope: "allow-uncertain" }, "baseline").journeys.length);
  walk(n, b, finish, 12);
  const passenger = solveWaypoints(n, [origin, park, finish], start, { ...options, takeBikeOnTransit: false }, "baseline").journeys[0];
  assert.ok(passenger); assert.deepEqual(passenger.transitLegs.filter(l => l.mode === "transit").map(l => l.bicycleOnBoard), [false]);
});

it("retains slower prefixes across actions when the whole-journey cycling maximum or minimum requires them", () => {
  for (const minimum of [false, true]) {
    const n = network(), origin = place(0), park = action(1, "park"), a = station(2), b = station(6), collect = action(7, "collect"), finish = place(8);
    const fast = bike(n, origin, park, minimum ? 2 : 5);
    const slow: CyclingRoute = { ...fast, minutes: minimum ? 5 : 8, ridingSeconds: minimum ? 300 : 120,
      pushingSeconds: minimum ? 0 : 360 };
    n.cyclingVariants = new Map([[cyclingKey(origin, park), [fast, slow]]]);
    walk(n, park, a); transit(n, a, b, 20, 30, "prohibited"); walk(n, b, collect); bike(n, collect, finish, 4);
    const o = { ...options, takeBikeOnTransit: false, minBikeMinutes: minimum ? 9 : 0, maxBikeMinutes: minimum ? 9 : 6 };
    const j = solveWaypoints(n, [origin, park, collect, finish], start, o, "baseline").journeys[0];
    assert.ok(j); assert.equal(j.transitLegs[0].cyclingRoute?.minutes, slow.minutes);
    assert.equal(metrics(j).bike, o.maxBikeMinutes);
    assert.equal(solveWaypoints(n, [origin, park, collect, finish], start, { ...o, maxBoardings: 0 }, "baseline").journeys.length, 0);
  }
});

it("keeps action journeys without transit and seeds their true latest departure with dwell", () => {
  const n = network(), origin = place(0), collect = action(1, "collect"), park = action(2, "park"), finish = place(3);
  collect.visit = { id: "pause", name: "Pause", category: "parking", minutes: 4, lat: collect.lat, lon: collect.lon };
  walk(n, origin, collect); bike(n, collect, park, 3); walk(n, park, finish);
  const o = { ...options, bicycleAtOrigin: false, maxBoardings: 0, minBikeMinutes: 3, maxBikeMinutes: 3 };
  for (const arriveBy of [undefined, at(60).toISOString()]) {
    const j = solveWaypoints(n, [origin, collect, park, finish], start, { ...o, arriveBy }, "baseline").journeys[0];
    assert.ok(j); assert.equal(j.totalMinutes, 11); assert.equal(j.trainMinutes, 0); assert.equal(j.changes, 0); assert.deepEqual(j.services, []);
    assert.deepEqual(j.transitLegs.filter(l => l.bicycleAction).map(l => l.bicycleAction), ["collect", "park"]);
    const visit = j.transitLegs.find(l => l.facilityVisit)!, pickup = j.transitLegs.find(l => l.bicycleAction === "collect")!;
    assert.equal(visit.bicycleWithTraveller, false); assert.equal(+visit.arrival!, +pickup.departure!);
    assert.equal(+j.startTime, +at(arriveBy ? 49 : 0)); assert.equal(+j.arrival, +at(arriveBy ? 60 : 11));
  }
});

it("uses every pre-boarding action and visit when computing arrive-by departure seeds", () => {
  const n = network(), origin = place(0), park = action(1, "park"), collect = action(2, "collect"), via = place(3), a = station(4), b = station(7), finish = place(8);
  collect.visit = { id: "pause", name: "Pause", category: "parking", minutes: 4, lat: collect.lat, lon: collect.lon };
  bike(n, origin, park); walk(n, park, collect, 3); bike(n, collect, via); bike(n, via, a); bike(n, b, finish);
  transit(n, a, b, 20, 30);
  const points = [origin, park, collect, via, finish], o = { ...options, arriveBy: at(40).toISOString() };
  assert.ok(arrivalDepartureSeeds(n, points, start, o).includes(+at(4)));
  const j = solveWaypoints(n, points, start, o, "baseline").journeys[0];
  assert.ok(j); assert.equal(+j.startTime, +at(4)); assert.equal(+j.arrival, +at(32));
});

it("does not teleport at either side of a leave or pickup stop sharing a station identity", () => {
  for (const kind of ["park", "collect"] as const) {
    const n = network(), origin = { ...place(0), stopId: "alias" }, stop = { ...action(1, kind), stopId: "alias" }, finish = place(2);
    const o = { ...options, bicycleAtOrigin: kind === "park", maxBoardings: 0 }, points = [origin, stop, finish];
    if (kind === "collect") { n.walking!.set(cyclingKey(origin, stop), zeroWalking(origin, stop)); bike(n, stop, finish); }
    else { n.cycling!.set(cyclingKey(origin, stop), zeroCycling(origin, stop)); walk(n, stop, finish); }
    assert.equal(solveWaypoints(n, points, start, o, "baseline").journeys.length, 0);
    const incoming = kind === "collect" ? walk(n, origin, stop) : bike(n, origin, stop);
    assert.ok(solveWaypoints(n, points, start, o, "baseline").journeys.length);
    incoming.endGapM = 30;
    assert.equal(solveWaypoints(n, points, start, o, "baseline").journeys.length, 0);
    incoming.endGapM = 0;
    if (kind === "collect") n.cycling!.set(cyclingKey(stop, finish), zeroCycling(stop, finish));
    else n.walking!.set(cyclingKey(stop, finish), zeroWalking(stop, finish));
    assert.equal(solveWaypoints(n, points, start, o, "baseline").journeys.length, 0);
  }
});

it("accepts an explicitly checked walking approach to a fixed action point", async () => {
  const n = network(), origin = place(0), anchor = place(.5), park = action(1, "park"), finish = place(2);
  const core = bike(n, origin, anchor, 2);
  const joined = await verifyCyclingEndpoints(core, origin, park, async (from, to) => footData(from, to, 2));
  n.cycling!.set(cyclingKey(origin, park), joined); walk(n, park, finish);
  const j = solveWaypoints(n, [origin, park, finish], start, { ...options, maxBoardings: 0 }, "baseline").journeys[0];
  assert.ok(j); assert.ok(j.transitLegs[0].cyclingRoute?.endpointWalking?.end); assert.equal(metrics(j).bike, 2);
});

it("preserves a finished riding phase while keeping the bicycle with the traveller", () => {
  const n = network(), origin = place(0), a = station(1), b = station(4), finish = place(5);
  walk(n, origin, a); bike(n, origin, a); walk(n, b, finish); bike(n, b, finish); const train = transit(n, a, b, 10, 20);
  const o = { ...options, cyclingFinished: true };
  assert.equal(endpointCyclingLimit(o, "access"), 0); assert.equal(endpointCyclingLimit(o, "egress"), 0);
  assert.equal(endpointIsWalking(o, "access"), true); assert.equal(endpointIsWalking(o, "egress"), true); assert.equal(cyclingTransferLimit(o, "extended"), 0);
  const j = solve(n, origin, finish, start, o, "extended").journeys[0];
  assert.ok(j); assert.equal(metrics(j).bike, 0); assert.ok(j.transitLegs.every(l => l.bicycleWithTraveller === true));
  train.bicycleEvidence!.permission = "prohibited";
  assert.equal(solve(n, origin, finish, start, o, "baseline").journeys.length, 0);
  assert.throws(() => validateOptions({ ...options, cyclingFinished: "yes" as unknown as boolean }), /continuation phase/);
});

it("can walk a retained bicycle directly through required stops after the riding phase ends", () => {
  const n = network(), origin = place(0), via = place(1), finish = place(2);
  via.visit = { id: "pause", name: "Pause", category: "parking", minutes: 4, lat: via.lat, lon: via.lon };
  walk(n, origin, via); walk(n, via, finish, 3); bike(n, origin, via, 1); bike(n, via, finish, 1);
  const o = { ...options, cyclingFinished: true, maxBoardings: 0 };
  for (const arriveBy of [undefined, at(60).toISOString()]) {
    const j = solveWaypoints(n, [origin, via, finish], start, { ...o, arriveBy }, "baseline").journeys[0];
    assert.ok(j); assert.equal(j.totalMinutes, 9); assert.equal(metrics(j).bike, 0);
    assert.deepEqual(j.transitLegs.map(l => l.mode), ["walk", "stop", "walk"]);
    assert.ok(j.transitLegs.every(l => l.bicycleWithTraveller === true));
    assert.equal(+j.startTime, +at(arriveBy ? 51 : 0));
  }
});

it("keeps recorded carriage authoritative for fares and reservations while preserving legacy preference fallback", () => {
  const n = network(), leg = transit(n, station(1), station(2), 10, 20);
  const recorded = { ...leg, bicycleOnBoard: true }, passenger = { ...leg, bicycleOnBoard: false };
  assert.equal(reservationMetrics([recorded], false).required, 1);
  assert.equal(fareSummary([recorded], DEFAULT_FARE_PROFILE, undefined, false).required, 1);
  assert.equal(reservationMetrics([passenger], true).required, 0);
  assert.equal(fareSummary([passenger], DEFAULT_FARE_PROFILE, undefined, true).required, 0);
  assert.equal(reservationMetrics([leg], true).required, 1);
  assert.equal(reservationMetrics([leg], false).required, 0);
});

it("does not restart start-only riding after leaving and collecting a bicycle", () => {
  const n = network(), origin = place(0), park = action(1, "park"), a = station(2), b = station(5), collect = action(6, "collect"), finish = place(7);
  bike(n, origin, park); walk(n, park, a); transit(n, a, b, 10, 20, "prohibited"); walk(n, b, collect);
  bike(n, collect, finish, 1); walk(n, collect, finish, 3);
  const j = solveWaypoints(n, [origin, park, collect, finish], start, { ...options, cyclingPosition: "start-only", takeBikeOnTransit: false }, "baseline").journeys[0];
  assert.ok(j); assert.equal(j.transitLegs.at(-1)!.mode, "walk"); assert.equal(j.transitLegs.at(-1)!.bicycleWithTraveller, true);
  assert.equal(metrics(j).bike, 2);
});

it("does not reopen boarding after end-only riding merely by leaving the bicycle", () => {
  const n = network(), origin = place(0), a = station(1), b = station(4), collect = action(5, "collect"), park = action(6, "park"), c = station(7), d = station(10), finish = place(11);
  walk(n, origin, a); transit(n, a, b, 10, 20, "prohibited"); walk(n, b, collect); bike(n, collect, park);
  walk(n, park, c); transit(n, c, d, 30, 40, "prohibited"); walk(n, d, finish);
  const points = [origin, collect, park, finish], o = { ...options, bicycleAtOrigin: false };
  assert.ok(solveWaypoints(n, points, start, o, "baseline").journeys.length);
  assert.equal(solveWaypoints(n, points, start, { ...o, cyclingPosition: "end-only" }, "baseline").journeys.length, 0);
});

it("keeps zero-time cycle guards effective after passenger and walking legs are cloned with custody", () => {
  const n = network(), origin = place(0), a = station(1), b = station(4), finish = place(5);
  walk(n, origin, a); walk(n, b, finish); const train = transit(n, a, b, 10, 20, "prohibited");
  const loop: TransitLeg = { ...train, mode: "walk", service: "zero-loop", from: a.name, to: a.name,
    fromId: a.id, toId: a.id, fromPoint: a, toPoint: a, departure: at(2), arrival: at(2), bicycleEvidence: undefined };
  n.edges.set("zero-loop", { id: "zero-loop", from: a.id, to: a.id, leg: loop });
  const o: Options = { ...options, bicycleAtOrigin: false, objectives: ["cheapest"] };
  for (const result of [solve(n, origin, finish, start, o, "baseline", 100),
    solveWaypoints(n, [origin, { ...origin, label: "Required start visit" }, finish], start, o, "baseline", 100)]) {
    assert.ok(result.journeys.length); assert.equal(result.limited, false);
    assert.ok(result.journeys.every(j => j.transitLegs.filter(l => l.service === "zero-loop").length <= 1));
    assert.ok(result.journeys.every(j => j.transitLegs.every(l => l.bicycleWithTraveller === false)));
  }
});
