import assert from "node:assert/strict";
import { it } from "node:test";
import { guestSettings } from "./travellerProfiles.ts";
import { DEFAULT_BICYCLE, validPassOn } from "./travelProfile.ts";
import { bicycleEditorChoice, chooseEditorBicycle, needsBicycleLength, profileEditorDefaults } from "./profileEditor.ts";

it("fills hidden editor defaults without inventing passenger or bicycle entitlements", () => {
  const initial = guestSettings();
  const edited = profileEditorDefaults(initial);
  assert.deepEqual(edited.fare.bicycle, DEFAULT_BICYCLE);
  assert.equal(edited.fare.organizedGroup, false);
  assert.equal(edited.fare.passenger, "full");
  assert.equal(edited.fare.annualBikePass, false);
  assert.equal(edited.fare.otherPass, undefined);
  assert.equal(initial.fare.bicycle, undefined);
});

it("preserves existing restrictions, combined passes and expired validity on ordinary edits", () => {
  const initial = guestSettings({
    passenger: "half-fare", annualBikePass: true, organizedGroup: true,
    passValidFrom: "2025-01-01", passValidThrough: "2025-12-31",
    bikePassValidThrough: "2025-12-31",
    otherPass: { name: "Saved regional pass", operator: "Example", coverage: "Zones 1–2", validThrough: "2025-12-31" },
    bicycle: { ...DEFAULT_BICYCLE, carriage: "bagged", selfLoading: false, drive: "assist25" },
  });
  const edited = profileEditorDefaults({ ...initial, pace: { ...initial.pace, flatSpeedKmh: 21 } });
  assert.deepEqual(edited.fare, initial.fare);
  assert.equal(validPassOn(edited.fare, "2026-11-28"), false);
  assert.equal(edited.fare.bicycle!.selfLoading, false);
  assert.equal(edited.fare.bicycle!.carriage, "bagged");
});

it("shows a trailer for an ordinary e-bike without creating a new routing bicycle kind", () => {
  const bicycle = { ...DEFAULT_BICYCLE, drive: "assist25" as const };
  const trailer = chooseEditorBicycle(bicycle, "with-trailer");
  assert.equal(bicycleEditorChoice(trailer), "with-trailer");
  assert.equal(trailer.kind, "ordinary");
  assert.equal(trailer.drive, "assist25");
  assert.equal(trailer.trailer, "detached");
  const detached = chooseEditorBicycle({ ...trailer, trailerWidthCm: 70 }, "ordinary");
  assert.equal(detached.trailer, "none");
  assert.equal(detached.trailerWidthCm, null);
  assert.equal(detached.drive, "assist25");
});

it("keeps length visible for special bikes and an already-entered oversize ordinary bicycle", () => {
  assert.equal(needsBicycleLength(DEFAULT_BICYCLE), false);
  for (const kind of ["cargo", "tandem", "recumbent", "adaptive", "other"] as const)
    assert.equal(needsBicycleLength({ ...DEFAULT_BICYCLE, kind }), true);
  assert.equal(needsBicycleLength({ ...DEFAULT_BICYCLE, lengthCm: 215 }), true);
  const trailer = chooseEditorBicycle({ ...DEFAULT_BICYCLE, kind: "tandem", lengthCm: 240 }, "with-trailer");
  assert.equal(trailer.kind, "tandem");
  assert.equal(trailer.lengthCm, 240);
});
