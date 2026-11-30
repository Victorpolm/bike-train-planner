import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { inspectStreetSteps, mappedVehicle, requireStreetMode, StreetMovementError } from "./streetMovement.ts";
import { analyseCyclingTerrain, terrainRule } from "./cyclingTerrain.ts";
import { cyclingEffort, parseCyclingRoute, zeroCycling } from "./cycling.ts";
import { parseFallbackRoute } from "./cyclingFallback.ts";
import { parseWalkingRoute } from "./walking.ts";
const captured = JSON.parse(readFileSync(new URL("./fixtures/street-mode-regressions-2026-11-27.json", import.meta.url), "utf8"));

it("retains observed mode evidence without converting ferry-shaped pushing to walking", () => {
  for (const step of captured.bosco.steps) {
    assert.equal(inspectStreetSteps([step])[0].movement, "unverified-pushing");
    assert.equal(mappedVehicle(step.osmTags), "ferry");
    assert.equal(terrainRule(step.osmTags).mode, "blocked");
  }
  assert.throws(() => requireStreetMode(captured.bosco.steps, "cycling"), StreetMovementError);
  assert.throws(() => requireStreetMode(captured.bosco.steps, "walking"), StreetMovementError);
  const observed = inspectStreetSteps(captured.longPushing.steps);
  assert.ok(Math.abs(observed.reduce((n, s) => n + (s.distanceM ?? 0), 0) - 875.7) < .01);
  assert.equal(observed.reduce((n, s) => n + (s.providerSeconds ?? 0), 0), 101);
  assert.throws(() => requireStreetMode(captured.longPushing.steps, "cycling"), /valid walking duration/);
});

it("times separately mapped pushing at walking pace, independently of rider speed or provider duration", () => {
  const from = { lat: 47, lon: 8 }, to = { lat: 47.007875, lon: 8 };
  // Synthetic land-way evidence isolates timing; it does not certify the
  // captured 875.7m fallback as pushable.
  const points = [{ ...from, distanceM: 0, elevationM: 400 }, { ...to, distanceM: 875.7, elevationM: 400 }];
  const route = analyseCyclingTerrain({ ...zeroCycling(from, to), distanceKm: .8757, ridingSeconds: 101,
    terrainBaseSeconds: 101, source: "BRouter", pace: { flatSpeedKmh: 30, electricAssist: true }, points, elevation: points,
    sections: [{ startM: 0, endM: 875.7, tags: { highway: "footway", bicycle: "dismount", foot: "yes" },
      surface: "Paved", infrastructure: "Unknown", speedLimit: "Unknown" }] });
  assert.ok(Math.abs(route.pushingSeconds! - 788.13) < 1e-7);
  assert.equal(route.ridingSeconds, 0); assert.equal(route.minutes, 14);
  assert.deepEqual(cyclingEffort(route), { bike: 0, walk: 14, elapsed: 14 });
  assert.equal(analyseCyclingTerrain(route).pushingSeconds, route.pushingSeconds);
});

it("rejects explicit vehicle modes and unknown labels in both bicycle and walking fallbacks", () => {
  const from = { lat: 47, lon: 8 }, to = { lat: 47.001, lon: 8 };
  for (const mode of ["ferry", "train", "tram", "driving", "pushing bike", "unrecognized"]) {
    const data = { code: "Ok", routes: [{ distance: 111.2, duration: 90, geometry: { type: "LineString", coordinates: [[8, 47], [8, 47.001]] }, legs: [{ steps: [{ mode, distance: 111.2, duration: 90 }] }] }] };
    assert.throws(() => parseFallbackRoute(data, from, to), StreetMovementError);
    assert.throws(() => parseWalkingRoute(data, from, to), StreetMovementError);
  }
});

it("does not hide an unmatched ferry message inside an unknown cycling interval", () => {
  const from = { lat: 47, lon: 8 }, to = { lat: 47.001, lon: 8 };
  const data = { features: [{ geometry: { type: "LineString", coordinates: [[8, 47], [8, 47.001]] },
    properties: { "track-length": 111.2, "total-time": 90,
      messages: [["Longitude", "Latitude", "WayTags"], [9000000, 46000000, "route=ferry bicycle=yes foot=yes"]] } }] };
  assert.throws(() => parseCyclingRoute(data, from, to), /vehicle segment/);
});
