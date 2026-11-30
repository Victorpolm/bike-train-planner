import assert from "node:assert/strict";
import { it } from "node:test";
import { planningWaypoints, requiresBicyclePickup, userWaypoints } from "./bicycleAvailability.ts";
import { canFollowWithBicycle, withoutBicycle } from "./bicycleContinuity.ts";
import { cyclingKey, parseCyclingRoute } from "./cycling.ts";
import { DEFAULT_OPTIONS, cyclingTransferLimit, emptyNetwork, metrics, solve, validateOptions, type Network, type Options, type Stop } from "./model.ts";
import { navigationTrip, navigationReplan, remainingNavigationStops } from "./navigation.ts";
import { validateRequiredStops } from "./requiredVisits.ts";
import { haversineKm, type Place, type Point } from "./routing.ts";
import { emptyJourneyLibrary, saveJourney, encodeJourneyLibrary, parseJourneyLibrary, validateSavedTrip } from "./savedJourneys.ts";
import { parseWalkingRoute } from "./walking.ts";
import { solveWaypoints } from "./waypoints.ts";
import { automaticCyclingTrip } from "./uiTripOptions.ts";

const start = new Date("2026-11-19T08:00:00Z"), at = (minutes: number) => new Date(+start + minutes * 60_000);
const origin: Place = { label: "Home", lat: 47, lon: 8 };
const a: Stop = { id: "A", name: "Departure station", lat: 47.001, lon: 8 };
const b: Stop = { id: "B", name: "Station near the bicycle", lat: 47.02, lon: 8 };
const c: Stop = { id: "C", name: "Faster arrival station", lat: 47.024, lon: 8.001 };
const pickup: Place = { label: "Second bicycle in the courtyard", lat: 47.021, lon: 8.001, stopId: b.id };
const destination: Place = { label: "Work", lat: 47.025, lon: 8.001 };
const leave: Place = { label: "Leave the first bicycle", lat: a.lat, lon: a.lon, bicycleAction: "park" };
const options: Options = { ...DEFAULT_OPTIONS, takeBikeOnTransit: false, cyclingPosition: "anywhere", bicyclePickup: pickup,
  objectives: ["fastest"], maxBikeMinutes: 30, maxAccessMinutes: 30, maxEgressMinutes: 30, maxWalkingMinutes: 10, maxBoardings: 2 };
function bike(network: Network, from: Point, to: Point, minutes: number) {
  network.cycling!.set(cyclingKey(from, to), parseCyclingRoute({ features: [{ geometry: { type: "LineString",
    coordinates: [[from.lon, from.lat, 400], [to.lon, to.lat, 400]] },
    properties: { "track-length": haversineKm(from, to) * 1000, "total-time": minutes * 60 } }] }, from, to));
}
function walk(network: Network, from: Point, to: Point, minutes: number) {
  const route = parseWalkingRoute({ code: "Ok", routes: [{ duration: minutes * 60, distance: haversineKm(from, to) * 1000,
    geometry: { type: "LineString", coordinates: [[from.lon, from.lat], [to.lon, to.lat]] },
    legs: [{ steps: [{ mode: "walking" }] }] }] }, from, to);
  network.walking!.set(cyclingKey(from, to), route);
  return route;
}
function ride(network: Network, from: Stop, to: Stop, departure: number, arrival: number) {
  const id = `${from.id}-${to.id}-${departure}`;
  network.edges.set(id, { id, from: from.id, to: to.id, leg: { mode: "transit", from: from.name, to: to.name,
    fromId: from.id, toId: to.id, fromPoint: from, toPoint: to, departure: at(departure), arrival: at(arrival),
    service: id, serviceName: null, direction: null, departurePlatform: null, arrivalPlatform: null } });
}
function fixture() {
  const network = emptyNetwork(); network.cycling = new Map(); network.walking = new Map();
  for (const stop of [a, b, c]) network.stops.set(stop.id, stop);
  bike(network, origin, a, 10); walk(network, origin, a, 2);
  walk(network, b, pickup, 5); bike(network, pickup, destination, 15);
  bike(network, c, destination, 1); // Tempting, but the second bicycle is not at C.
  bike(network, c, pickup, 2); // Also unavailable before collecting that bicycle.
  bike(network, origin, pickup, 12); // Cannot skip the preceding explicit leave stop.
  bike(network, pickup, c, 1); // Cannot carry the collected bicycle onto another train.
  ride(network, a, b, 20, 40); ride(network, a, c, 20, 25); ride(network, c, b, 27, 30);
  return network;
}
const stops = (o: Options = options) => planningWaypoints(o.bicycleAtOrigin === false ? [] : [leave], o);
const points = (o: Options = options) => [origin, ...stops(o), destination];

it("migrates only explicitly stored legacy pickup locations and keeps them independent of other preferences", () => {
  assert.equal(requiresBicyclePickup(options), true);
  assert.equal(requiresBicyclePickup({ ...options, takeBikeOnTransit: true }), true);
  assert.equal(requiresBicyclePickup({ ...options, cyclingPosition: "start-only" }), true);
  assert.equal(requiresBicyclePickup({ ...options, bicyclePickup: undefined }), false);
  assert.doesNotThrow(() => validateOptions({ ...options, bicyclePickup: undefined }));
  assert.throws(() => validateOptions({ ...options, bicyclePickup: { ...pickup, lat: NaN } }), /valid bicycle pickup/);
  const ordinary = Array.from({ length: 4 }, (_, index) => ({ ...origin, label: `Visit ${index}` }));
  const planned = planningWaypoints(ordinary, options);
  validateRequiredStops(planned);
  assert.equal(planned.length, 5); assert.equal(planned.at(-1)!.stopId, undefined);
  assert.deepEqual(userWaypoints(planned), ordinary);
  assert.deepEqual(planningWaypoints(planned, options), planned, "Replanning must not append a duplicate collection stop");
  assert.throws(() => validateRequiredStops([...planned, planned.at(-1)!]), /one valid bicycle pickup/);
  assert.equal(withoutBicycle(options).bicyclePickup, undefined);
  assert.equal(withoutBicycle({ ...options, bicycleCollectedAt: pickup }).bicycleCollectedAt, undefined);
  assert.throws(() => validateOptions({ ...options, bicycleCollectedAt: { ...pickup, lon: Infinity } }), /collection record/);
  assert.equal(cyclingTransferLimit(options, "extended"), 0);
});

it("leaves the first bicycle at the explicit stop, walks to the fixed second bicycle and then resumes cycling", () => {
  for (const mode of ["baseline", "extended"] as const) {
    const result = solveWaypoints(fixture(), points(), start, options, mode).journeys;
    assert.ok(result.length);
    for (const journey of result) {
      const actions = journey.transitLegs.filter(leg => leg.bicycleAction);
      assert.deepEqual(actions.map(leg => leg.bicycleAction), ["park", "collect"]);
      assert.deepEqual(actions[1].toPoint, points()[2]);
      const collection = journey.transitLegs.indexOf(actions[1]);
      const firstTransit = journey.transitLegs.findIndex(leg => leg.mode === "transit");
      assert.ok(collection > firstTransit);
      assert.ok(journey.transitLegs.slice(firstTransit, collection).every(leg => leg.mode !== "bike"));
      assert.ok(journey.transitLegs.slice(collection + 1).every(leg => leg.mode !== "transit"));
      assert.equal(metrics(journey).bike, 25); assert.equal(metrics(journey).walk, 5);
      assert.equal(journey.transitLegs.at(-1)!.fromPoint?.lat, pickup.lat);
    }
  }
  assert.equal(solve(fixture(), origin, destination, start, options, "extended").journeys.length, 0,
    "The simpler solver cannot treat every alighting station as a bicycle location");
});

it("an explicit start without a bicycle preserves the same collection location under arrival deadlines", () => {
  const o: Options = { ...options, bicycleAtOrigin: false, cyclingPosition: "end-only", arriveBy: at(60).toISOString() };
  const result = solveWaypoints(fixture(), points(o), start, o, "baseline").journeys;
  assert.ok(result.length);
  for (const journey of result) {
    assert.equal(journey.transitLegs[0].mode, "walk");
    assert.equal(journey.transitLegs.filter(leg => leg.bicycleAction === "park").length, 0);
    assert.equal(metrics(journey).bike, 15); assert.equal(metrics(journey).walk, 7);
    assert.ok(+journey.arrival <= +at(60));
    assert.equal(+journey.startTime, +at(15));
  }
});

it("does not collect from another station alias or through an unchecked pedestrian snap", () => {
  const network = fixture(); network.walking!.delete(cyclingKey(b, pickup));
  assert.equal(solveWaypoints(network, points(), start, options, "extended").journeys.length, 0);
  network.walking!.set(cyclingKey(b, pickup), { ...walk(network, b, pickup, 5), endGapM: 30 });
  assert.equal(solveWaypoints(network, points(), start, options, "baseline").journeys.length, 0);
  const wrong = points(); wrong[2] = { ...wrong[2], lat: c.lat, lon: c.lon };
  assert.throws(() => solveWaypoints(fixture(), wrong, start, options, "baseline"), /specified location/);
});

it("keeps total riding minimum and maximum binding across the two separate bicycles", () => {
  const network = fixture();
  assert.ok(solveWaypoints(network, points(), start, { ...options, minBikeMinutes: 25, maxBikeMinutes: 25 }, "baseline").journeys.length);
  assert.equal(solveWaypoints(network, points(), start, { ...options, minBikeMinutes: 26 }, "baseline").journeys.length, 0);
  assert.equal(solveWaypoints(network, points(), start, { ...options, maxBikeMinutes: 24 }, "baseline").journeys.length, 0);
  assert.equal(solveWaypoints(network, points(), start, { ...options, maxWalkingMinutes: 4 }, "baseline").journeys.length, 0);
});

it("preserves collection and parking through saved journeys and explicit navigation confirmations", () => {
  const journey = solveWaypoints(fixture(), points(), start, options, "baseline").journeys[0];
  const input = { key: "two-bicycles", journey, cycling: null, origin, destination, waypoints: stops(),
    options, mode: "baseline" as const, start };
  const restored = parseJourneyLibrary(encodeJourneyLibrary(saveJourney(emptyJourneyLibrary(), input, 0, "Two bicycles", "test", start))).journeys[0].trip;
  const trip = navigationTrip(restored), collectIndex = trip.stages.findIndex(stage => stage.leg?.bicycleAction === "collect");
  const parkIndex = trip.stages.findIndex(stage => stage.leg?.bicycleAction === "park");
  assert.equal(trip.stages[collectIndex - 1].completedVisits, 1);
  assert.equal(trip.stages[collectIndex].completedVisits, 2);
  assert.ok(remainingNavigationStops(trip, collectIndex).some(point => point.bicyclePickup));
  assert.deepEqual(remainingNavigationStops(trip, collectIndex + 1), []);
  const now = +at(45), fix = { ...pickup, timestamp: now, accuracy: 5 };
  const beforeCollection = navigationReplan(trip, collectIndex, false, null, fix, now);
  assert.equal(beforeCollection.options.bicycleAtOrigin, false);
  assert.ok(beforeCollection.waypoints.some(point => point.bicyclePickup));
  const currentBeforeCollection = navigationReplan(automaticCyclingTrip(trip), collectIndex, false, null, fix, now);
  assert.equal(currentBeforeCollection.options.bicycleAtOrigin, false);
  assert.deepEqual(currentBeforeCollection.options.bicyclePickup, beforeCollection.options.bicyclePickup);
  assert.deepEqual(currentBeforeCollection.waypoints, beforeCollection.waypoints);
  assert.equal(currentBeforeCollection.options.maxBoardings, beforeCollection.options.maxBoardings);
  const next = navigationReplan(trip, collectIndex + 1, false, null, fix, now);
  assert.equal(next.bikeOnly, true); assert.equal(next.options.bicyclePickup, undefined);
  assert.equal(next.options.bicycleCollectedAt?.lat, pickup.lat);
  assert.equal(!!next.options.walkingOnly, false); assert.equal(next.options.maxBikeMinutes, 20);
  const afterParking = navigationReplan(trip, parkIndex + 1, false, null, { ...a, timestamp: +at(11), accuracy: 5 }, +at(11));
  assert.equal(afterParking.options.cyclingPosition, "anywhere"); assert.equal(afterParking.options.bicycleAtOrigin, false);
  assert.equal(afterParking.options.bicyclePickup?.lat, pickup.lat);
  assert.equal(afterParking.options.maxBikeMinutes, 20);
  const onwardRoute = journey.transitLegs.at(-1)!.cyclingRoute!;
  const onward = { ...restored, journey: null, cycling: { routes: [onwardRoute], minutes: onwardRoute.minutes,
    distanceKm: onwardRoute.distanceKm, arrival: at(60) }, origin: pickup, waypoints: [], options: next.options };
  assert.equal(canFollowWithBicycle(onward, { place: origin, parkedAt: start }), true,
    "The collected second bicycle is available even while the first one remains parked elsewhere");
  const onwardSaved = parseJourneyLibrary(encodeJourneyLibrary(saveJourney(emptyJourneyLibrary(), onward, 0, "Collected bicycle", "next", start))).journeys[0].trip;
  assert.equal(onwardSaved.options.bicycleCollectedAt?.lat, pickup.lat);
  restored.journey!.transitLegs.find(leg => leg.bicycleAction)!.bicycleAction = "teleport" as "park";
  assert.throws(() => validateSavedTrip(restored), /Invalid saved bicycle action/);
});

it("can use an explicitly waiting second bicycle while preserving the other parked-bicycle record", () => {
  const o: Options = { ...options, bicycleAtOrigin: false, cyclingPosition: "end-only" };
  const journey = solveWaypoints(fixture(), points(o), start, o, "baseline").journeys[0];
  const trip = { key: "second-bike", journey, cycling: null, origin, destination, waypoints: planningWaypoints([], o),
    options: o, mode: "baseline" as const, start };
  const parked = { place: origin, parkedAt: start };
  assert.equal(canFollowWithBicycle(trip, parked), true);
  assert.equal(canFollowWithBicycle({ ...trip, options }, parked), false, "A first bicycle cannot be assumed at the origin");
  const missingAction = { ...journey, transitLegs: journey.transitLegs.filter(leg => !leg.bicycleAction) };
  assert.equal(canFollowWithBicycle({ ...trip, journey: missingAction }, parked), false);
  assert.equal(parked.place, origin);
});

it("replans a feasible bike-only reference without adding the unused transit pickup", () => {
  const network = fixture(), route = network.cycling!.get(cyclingKey(pickup, destination))!;
  const trip = navigationTrip({ key: "reference", journey: null, cycling: { routes: [route], minutes: route.minutes,
    distanceKm: route.distanceKm, arrival: at(route.minutes) }, origin: pickup, destination, waypoints: [], options, mode: "baseline", start });
  const now = +start, fix = { ...pickup, timestamp: now, accuracy: 5 };
  const request = navigationReplan(trip, 0, false, null, fix, now);
  assert.equal(request.bikeOnly, true); assert.equal(request.options.bicyclePickup, undefined);
  assert.deepEqual(request.waypoints, []); validateOptions(request.options);
  const withoutOriginBike = { ...trip, options: { ...options, bicycleAtOrigin: false, cyclingPosition: "end-only" as const } };
  assert.equal(canFollowWithBicycle(withoutOriginBike, null), false);
  assert.throws(() => navigationReplan(withoutOriginBike, 0, false, null, fix, now), /bicycle at the starting point/);
});

it("reads older end-only snapshots without inventing a bicycle location or hiding the other saved trips", () => {
  const o: Options = { ...options, bicycleAtOrigin: false, cyclingPosition: "end-only" };
  const journey = solveWaypoints(fixture(), points(o), start, o, "baseline").journeys[0];
  const trip = { key: "current", journey, cycling: null, origin, destination, waypoints: planningWaypoints([], o),
    options: o, mode: "baseline" as const, start };
  const library = saveJourney(emptyJourneyLibrary(), trip, 0, "Current", "current", start);
  const legacy = { ...trip, key: "legacy", options: { ...o, bicyclePickup: undefined }, waypoints: [],
    journey: { ...journey, waypoints: [], transitLegs: journey.transitLegs.filter(leg => !leg.bicycleAction) } };
  library.journeys.push({ id: "legacy", name: "Previous saved trip", savedAt: start, trip: legacy, stage: 0 });
  const restored = parseJourneyLibrary(encodeJourneyLibrary(library));
  assert.equal(restored.journeys.length, 2);
  assert.equal(restored.journeys[1].trip.options.bicyclePickup, undefined);
  assert.equal(restored.journeys[1].trip.options.takeBikeOnTransit, false);
  assert.equal(canFollowWithBicycle(restored.journeys[1].trip, null), false);
  assert.throws(() => saveJourney(emptyJourneyLibrary(), legacy, 0, "New trip", "new", start), /bicycle is waiting/);
});
