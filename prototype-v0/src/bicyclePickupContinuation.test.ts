import assert from "node:assert/strict";
import { it } from "node:test";
import { planningWaypoints } from "./bicycleAvailability.ts";
import { canFollowWithBicycle } from "./bicycleContinuity.ts";
import { cyclingKey, parseCyclingRoute } from "./cycling.ts";
import { DEFAULT_FARE_PROFILE, fareSummary } from "./fares.ts";
import { reservationMetrics } from "./journeyObjectives.ts";
import { DEFAULT_OPTIONS, emptyNetwork, type Network, type Options, type Stop } from "./model.ts";
import { navigationReplan, navigationTrip } from "./navigation.ts";
import { fareQuery, type OnlineFare } from "./onlineFare.ts";
import { haversineKm, type Place, type Point, type TransitLeg } from "./routing.ts";
import { emptyJourneyLibrary, encodeJourneyLibrary, parseJourneyLibrary, saveJourney, validateSavedTrip } from "./savedJourneys.ts";
import { parseWalkingRoute } from "./walking.ts";
import { solveWaypoints } from "./waypoints.ts";

const start = new Date("2026-11-25T08:00:00Z");
const at = (minutes: number) => new Date(+start + minutes * 60_000);
const home: Place = { label: "Home without a bicycle", lat: 47, lon: 8 };
const pickup: Place = { label: "Stored bicycle", lat: 47.02, lon: 8 };
const destination: Place = { label: "Destination", lat: 47.04, lon: 8 };
const a: Stop = { id: "A", name: "A", lat: 47.001, lon: 8 };
const b: Stop = { id: "B", name: "B", lat: 47.019, lon: 8 };
const c: Stop = { id: "C", name: "C", lat: 47.023, lon: 8 };
const d: Stop = { id: "D", name: "D", lat: 47.039, lon: 8 };
const options: Options = { ...DEFAULT_OPTIONS, bicycleAtOrigin: false, bicyclePickup: pickup, takeBikeOnTransit: true,
  cyclingPosition: "anywhere", bicycleScope: "confirmed", objectives: ["fastest", "fewer-reservations"],
  maxWalkingMinutes: 10, maxBikeMinutes: 20, maxAccessMinutes: 20, maxEgressMinutes: 20, maxBoardings: 2 };
const points = [home, ...planningWaypoints([], options), destination];

function route(network: Network, from: Point, to: Point, minutes: number, walk = false) {
  if (walk) network.walking!.set(cyclingKey(from, to), parseWalkingRoute({ code: "Ok", routes: [{ duration: minutes * 60,
    distance: haversineKm(from, to) * 1000, geometry: { type: "LineString", coordinates: [[from.lon, from.lat], [to.lon, to.lat]] },
    legs: [{ steps: [{ mode: "walking" }] }] }] }, from, to));
  else network.cycling!.set(cyclingKey(from, to), parseCyclingRoute({ features: [{ geometry: { type: "LineString",
    coordinates: [[from.lon, from.lat, 400], [to.lon, to.lat, 400]] },
    properties: { "track-length": haversineKm(from, to) * 1000, "total-time": minutes * 60 } }] }, from, to));
}
function transit(network: Network, from: Stop, to: Stop, dep: number, arr: number, permission: "allowed" | "prohibited" | "unknown") {
  const leg: TransitLeg = { mode: "transit", from: from.name, to: to.name, fromId: from.id, toId: to.id,
    fromPoint: from, toPoint: to, departure: at(dep), arrival: at(arr), service: `${from.id}-${to.id}`, serviceName: null,
    operator: "Unreviewed fixture operator", category: "R", direction: null, departurePlatform: null, arrivalPlatform: null };
  leg.bicycleEvidence = { permission, fromId: from.id, toId: to.id, departure: leg.departure!.toISOString(),
    operator: leg.operator!, service: leg.service, conditions: [],
    source: { title: "Synthetic service evidence", url: "https://example.com", checked: "2026-11-25" },
    prerequisites: { bikeTicket: "required", bikeReservation: "required" } };
  network.edges.set(leg.service, { id: leg.service, from: from.id, to: to.id, leg });
  return leg;
}
function fixture() {
  const network = emptyNetwork(); network.walking = new Map(); network.cycling = new Map();
  for (const stop of [a, b, c, d]) network.stops.set(stop.id, stop);
  route(network, home, a, 2, true); route(network, b, pickup, 3, true);
  route(network, pickup, c, 4); route(network, d, destination, 5);
  transit(network, a, b, 10, 20, "prohibited"); transit(network, c, d, 30, 40, "allowed");
  return network;
}

it("permits passenger-only transport before collection and bicycle-carrying transport afterwards", () => {
  for (const mode of ["baseline", "extended"] as const) {
    const result = solveWaypoints(fixture(), points, start, options, mode);
    assert.ok(result.journeys.length);
    for (const journey of result.journeys) {
      assert.deepEqual(journey.transitLegs.filter(l => l.mode === "transit").map(l => l.bicycleOnBoard), [false, true]);
      assert.equal(+journey.arrival, +at(45));
      assert.equal(journey.transitLegs.filter(l => l.bicycleAction === "collect").length, 1);
      assert.equal(journey.transitLegs.filter(l => l.bicycleAction === "park").length, 0);
      assert.equal(reservationMetrics(journey.transitLegs).required, 1);
      const fare = fareSummary(journey.transitLegs, DEFAULT_FARE_PROFILE);
      assert.equal(fare.prohibited, false); assert.equal(fare.required, 1);
    }
  }
});

it("applies known and unknown bicycle restrictions only after the bicycle has been collected", () => {
  const network = fixture();
  network.edges.get("C-D")!.leg.bicycleEvidence!.permission = "prohibited";
  assert.equal(solveWaypoints(network, points, start, options, "baseline").journeys.length, 0);
  assert.equal(solveWaypoints(network, points, start, { ...options, bicycleScope: "allow-uncertain" }, "baseline").journeys.length, 0);
  network.edges.get("C-D")!.leg.bicycleEvidence!.permission = "unknown";
  assert.equal(solveWaypoints(network, points, start, options, "baseline").journeys.length, 0);
  assert.ok(solveWaypoints(network, points, start, { ...options, bicycleScope: "allow-uncertain" }, "baseline").journeys.length);
});

it("can collect the bicycle on foot before the first public-transport service", () => {
  const network = fixture(), nearbyHome = { ...home, lat: 47.0195, lon: 8.001 };
  network.edges.delete("A-B"); route(network, nearbyHome, pickup, 5, true);
  const journey = solveWaypoints(network, [nearbyHome, ...points.slice(1)], start, options, "baseline").journeys[0];
  assert.ok(journey);
  const collect = journey.transitLegs.findIndex(l => l.bicycleAction === "collect");
  assert.ok(collect >= 0 && collect < journey.transitLegs.findIndex(l => l.mode === "transit"));
  assert.deepEqual(journey.transitLegs.filter(l => l.mode === "transit").map(l => l.bicycleOnBoard), [true]);
});

it("can walk the collected bicycle to another train when riding is restricted to the journey end", () => {
  const network = fixture(); route(network, pickup, c, 6, true);
  transit(network, c, d, 40, 50, "allowed");
  const journey = solveWaypoints(network, points, start, { ...options, cyclingPosition: "end-only" }, "baseline").journeys[0];
  assert.ok(journey);
  const lastTransit = journey.transitLegs.findLastIndex(l => l.mode === "transit");
  assert.ok(journey.transitLegs.slice(0, lastTransit).every(l => l.mode !== "bike"));
  assert.equal(journey.transitLegs[lastTransit].bicycleOnBoard, true);
  assert.ok(journey.transitLegs.slice(lastTransit + 1).some(l => l.mode === "bike"));
});

it("preserves custody in saved journeys and permits normal onward replanning after collection", () => {
  const journey = solveWaypoints(fixture(), points, start, options, "baseline").journeys[0];
  const input = { key: "pickup-onward", journey, cycling: null, origin: home, destination,
    waypoints: planningWaypoints([], options), options, start, mode: "baseline" as const };
  const restored = parseJourneyLibrary(encodeJourneyLibrary(saveJourney(emptyJourneyLibrary(), input, 0, "Pickup then train", "p", start))).journeys[0].trip;
  assert.equal(canFollowWithBicycle(restored, { place: a, parkedAt: start }), true);
  const trip = navigationTrip(restored), collect = trip.stages.findIndex(s => s.leg?.bicycleAction === "collect");
  const next = navigationReplan(trip, collect + 1, false, null, { ...pickup, timestamp: +at(23), accuracy: 5 }, +at(23));
  assert.equal(next.bikeOnly, false); assert.equal(next.options.bicycleAtOrigin, true);
  assert.equal(next.options.bicyclePickup, undefined); assert.equal(next.options.takeBikeOnTransit, true);
  assert.equal(next.options.maxBoardings, 1); assert.equal(next.options.cyclingPosition, "anywhere");
  restored.journey!.transitLegs.find(l => l.mode === "transit")!.bicycleOnBoard = "yes" as unknown as boolean;
  assert.throws(() => validateSavedTrip(restored), /Invalid saved bicycle custody/);
});

it("does not restore a used boarding allowance when replanning after bicycle collection", () => {
  const network = fixture(); route(network, pickup, destination, 15);
  const usedOptions = { ...options, maxBoardings: 1 };
  const journey = solveWaypoints(network, points, start, usedOptions, "baseline").journeys[0];
  assert.ok(journey);
  const trip = navigationTrip({ key: "last-boarding", journey, cycling: null, origin: home, destination,
    waypoints: planningWaypoints([], usedOptions), options: usedOptions, start, mode: "baseline" });
  const collect = trip.stages.findIndex(s => s.leg?.bicycleAction === "collect");
  const next = navigationReplan(trip, collect + 1, false, null, { ...pickup, timestamp: +at(23), accuracy: 5 }, +at(23));
  assert.equal(next.bikeOnly, true); assert.equal(next.options.maxBoardings, 0);
});

it("does not request a whole-route bicycle ticket for a passenger-only prefix", () => {
  const network = fixture(), legs = [...network.edges.values()].map(e => ({ ...e.leg, bicycleOnBoard: e.from === "C" }));
  const query = fareQuery(legs, DEFAULT_FARE_PROFILE);
  assert.ok(query); assert.equal(query.bicycle, false); assert.equal(query.segments.length, 2);
});

it("prices the bicycle suffix while preserving the whole passenger quote without summing segment fares", () => {
  const network = fixture();
  const prefix = { ...network.edges.get("A-B")!.leg, bicycleOnBoard: false };
  const suffix: TransitLeg = { ...network.edges.get("C-D")!.leg, bicycleEvidence: undefined,
    from: "Zürich HB", to: "Baden", fromId: "8503000", toId: "8503504", operator: "SBB", category: "IR", service: "IR35", bicycleOnBoard: true };
  const quote: OnlineFare = { status: "quoted", checked: "2026-11-25", environment: "test",
    passenger: { chf: 100, product: "Whole passenger journey", productId: "passenger" },
    bicycle: { chf: 2, product: "Inapplicable whole-route bicycle quote", productId: "bike" } };
  const fare = fareSummary([prefix, suffix], DEFAULT_FARE_PROFILE, quote);
  assert.equal(fare.prohibited, false); assert.equal(fare.required, 0);
  assert.equal(fare.passengerChf, 100, "The passenger quote still covers the complete journey");
  assert.equal(fare.bikeChf, 7.1, "Use the checked bicycle suffix tariff, not a full-route bicycle quote");
  assert.equal(fare.reservationChf, 0); assert.equal(fare.totalChf, 107.1);
});
