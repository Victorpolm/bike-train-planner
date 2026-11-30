import assert from "node:assert/strict";
import { it } from "node:test";
import { canFollowWithBicycle } from "./bicycleContinuity.ts";
import { cyclingKey, parseCyclingRoute } from "./cycling.ts";
import { DEFAULT_OPTIONS, emptyNetwork, type Options } from "./model.ts";
import { navigationTrip, type NavigationInput } from "./navigation.ts";
import { haversineKm, type Place, type TransitLeg } from "./routing.ts";
import { solveWaypoints } from "./waypoints.ts";

// Retain the confirmed-stage regression from GitHub 7eb7c0c / main 07926e5,
// alongside the Site's independent bicycle-availability tests.
const start = new Date("2026-11-26T08:00:00Z"), at = (minutes: number) => new Date(+start + minutes * 60_000);
const origin: Place = { label: "Home", lat: 47, lon: 8 };
const leave: Place = { label: "Leave at A", lat: 47.002, lon: 8, stopId: "A", bicycleAction: "park" };
const pickup: Place = { label: "Collect at B", lat: 47.2, lon: 8.3, stopId: "B", bicycleAction: "collect" };
const destination: Place = { label: "Work", lat: 47.202, lon: 8.3 };

function input(legacyPickup = false): NavigationInput {
  const n = emptyNetwork(); n.cycling = new Map(); n.walking = new Map();
  const collect = { ...pickup, ...(legacyPickup ? { bicyclePickup: true } : {}) };
  const options: Options = { ...DEFAULT_OPTIONS, takeBikeOnTransit: false, objectives: ["fastest"], maxBikeMinutes: 30,
    maxAccessMinutes: 30, maxEgressMinutes: 30, maxWalkingMinutes: 10, horizonMinutes: 60, bicycleScope: "confirmed",
    ...(legacyPickup ? { bicyclePickup: pickup } : {}) };
  for (const [from, to] of [[origin, leave], [collect, destination]]) {
    n.cycling.set(cyclingKey(from, to), parseCyclingRoute({ features: [{ geometry: { type: "LineString",
      coordinates: [[from.lon, from.lat, 400], [to.lon, to.lat, 400]] }, properties: {
      "track-length": haversineKm(from, to) * 1000, "total-time": 240,
    } }] }, from, to));
  }
  for (const p of [leave, collect]) n.stops.set(p.stopId!, { id: p.stopId!, name: p.label, lat: p.lat, lon: p.lon });
  const leg: TransitLeg = { mode: "transit", from: leave.label, to: collect.label, fromPoint: leave, toPoint: collect,
    fromId: "A", toId: "B", departure: at(10), arrival: at(30), service: "Fixture IR", serviceName: null,
    direction: null, operator: "Unreviewed fixture operator", category: "IR", departurePlatform: null, arrivalPlatform: null };
  n.edges.set("ride", { id: "ride", from: "A", to: "B", leg });
  const points = [origin, leave, collect, destination];
  const journey = solveWaypoints(n, points, start, options, "baseline").journeys[0];
  assert.ok(journey, "The fixture has an explicit leave, passenger leg and second-bike collection");
  return { key: journey.id, journey, cycling: null, origin, destination, waypoints: points.slice(1, -1), options, start, mode: "baseline" };
}

it("allows a passenger prefix to a second bicycle without erasing a different parked-bike record", () => {
  const trip = input(), parked = { place: leave, parkedAt: start };
  assert.equal(canFollowWithBicycle(trip, parked), false);
  const navigation = navigationTrip(trip), afterPark = navigation.stages.findIndex(s => s.leg?.bicycleAction === "park") + 1;
  assert.ok(afterPark > 0);
  assert.equal(canFollowWithBicycle(trip, parked, afterPark), true);
  assert.deepEqual(parked, { place: leave, parkedAt: start });
});

it("resumes with the explicitly collected bicycle while retaining the other parked bicycle", () => {
  const trip = input(), parked = { place: leave, parkedAt: start };
  const navigation = navigationTrip(trip), afterCollect = navigation.stages.findIndex(s => s.leg?.bicycleAction === "collect") + 1;
  assert.ok(afterCollect > 0);
  assert.equal(canFollowWithBicycle(trip, parked, afterCollect), true);
  assert.deepEqual(parked, { place: leave, parkedAt: start });
  assert.equal(trip.options.bicycleCollectedAt, undefined, "Checking resume must not rewrite the saved trip");
});

it("resumes a Site legacy pickup without adding a second collection to the remaining journey", () => {
  const trip = input(true), parked = { place: leave, parkedAt: start };
  const navigation = navigationTrip(trip);
  const afterPark = navigation.stages.findIndex(s => s.leg?.bicycleAction === "park") + 1;
  const afterCollect = navigation.stages.findIndex(s => s.leg?.bicycleAction === "collect") + 1;
  assert.ok(afterPark > 0 && afterCollect > afterPark);
  assert.equal(canFollowWithBicycle(trip, parked, afterPark), true);
  assert.equal(canFollowWithBicycle(trip, parked, afterCollect), true);
  assert.equal(trip.options.bicyclePickup, pickup, "Checking resume must preserve the original legacy record");
});
