import assert from "node:assert/strict";
import { it } from "node:test";
import { bicyclePossessionAtStages, planningWaypoints } from "./bicycleAvailability.ts";
import { DEFAULT_OPTIONS, validateOptions } from "./model.ts";
import { automaticCyclingOptions } from "./uiTripOptions.ts";

it("new UI policy removes legacy phases without restoring spent resources or changing an exact bicycle pickup", () => {
  const origin = { label: "Start on foot", lat: 47, lon: 8 };
  const pickup = { label: "My parked bicycle", lat: 47.01, lon: 8.01 };
  const destination = { label: "Finish", lat: 47.02, lon: 8.02 };
  for (const cyclingPosition of ["start-only", "end-only", "anywhere"] as const) {
    const original = { ...DEFAULT_OPTIONS, cyclingPosition, cyclingFinished: true, bicycleAtOrigin: false,
      bicyclePickup: pickup, takeBikeOnTransit: false, maxBoardings: 0, minBikeMinutes: 3, maxBikeMinutes: 7,
      maxAccessMinutes: 4, maxEgressMinutes: 5, maxIntermediateMinutes: 2, maxCyclingTransfers: 0 };
    const before = JSON.stringify(original), current = automaticCyclingOptions(original);
    validateOptions(current);
    assert.equal(current.cyclingPosition, "anywhere"); assert.equal(current.cyclingFinished, false);
    assert.equal(current.maxWalkingMinutes, "unlimited");
    assert.deepEqual({ ...current, cyclingPosition, cyclingFinished: true, maxWalkingMinutes: 30 }, original);
    assert.equal(JSON.stringify(original), before);
    const points = [origin, ...planningWaypoints([], current), destination];
    assert.deepEqual(bicyclePossessionAtStages(points, current), [false, true, true]);
    assert.equal(points[1].lat, pickup.lat); assert.equal(points[1].lon, pickup.lon);
  }
});
