import assert from "node:assert/strict";
import { it } from "node:test";
import { canReachCyclingArrival } from "./cyclingAcquisitionBounds.ts";

const pace = { flatSpeedKmh: 25, electricAssist: false };
const at = (value: string) => +new Date(value);
const prefix = { time: at("2026-11-29T23:00:00Z"), bike: 0 };
const cutoff = at("2026-11-30T08:48:00Z");

it("defers a long routed detour even with unlimited walking, but admits a short alternate", () => {
  assert.equal(canReachCyclingArrival(93.317, [prefix], cutoff, 30, 30, pace), false);
  assert.equal(canReachCyclingArrival(88.352, [prefix], cutoff, 30, 30, pace), false);
  assert.equal(canReachCyclingArrival(10, [prefix], cutoff, 30, 30, pace), true);
});

it("does not replace unlimited walking with a riding-distance cutoff", () => {
  // At least some of this route must be walked under the model's maximum speed.
  // A terrain check is still worthwhile: its optimistic elapsed time fits.
  assert.equal(canReachCyclingArrival(30, [prefix], prefix.time + 51 * 60_000, 30, 30, pace), true);
  assert.equal(canReachCyclingArrival(30, [prefix], prefix.time + 49 * 60_000, 30, 30, pace), false);
});

it("respects already consumed riding and tests every compatible prefix", () => {
  const mostlySpent = { ...prefix, bike: 29 };
  const oneHour = prefix.time + 60 * 60_000;
  assert.equal(canReachCyclingArrival(30, [mostlySpent], oneHour, 30, 30, pace), false);
  assert.equal(canReachCyclingArrival(30, [mostlySpent, prefix], oneHour, 30, 30, pace), true);
  assert.equal(canReachCyclingArrival(30, [prefix], oneHour, 30, 1, pace), false);
});

it("reconsiders a deferred candidate when the graph gains an earlier prefix or a later admissible incumbent", () => {
  assert.equal(canReachCyclingArrival(90, [prefix], cutoff, 30, 30, pace), false);
  assert.equal(canReachCyclingArrival(90, [{ time: prefix.time - 3 * 3_600_000, bike: 0 }], cutoff, 30, 30, pace), true);
  assert.equal(canReachCyclingArrival(90, [prefix], cutoff + 3 * 3_600_000, 30, 30, pace), true);
});

it("keeps equality and unavailable timing evidence eligible", () => {
  const exact = prefix.time + 50 * 60_000;
  assert.equal(canReachCyclingArrival(30, [prefix], exact, 30, 30, pace), true);
  assert.equal(canReachCyclingArrival(90, [], cutoff, 30, 30, pace), true);
  assert.equal(canReachCyclingArrival(90, [prefix], cutoff, 30, 30), true);
  assert.equal(canReachCyclingArrival(NaN, [prefix], cutoff, 30, 30, pace), true);
  assert.equal(canReachCyclingArrival(90, [{ time: NaN, bike: 0 }], cutoff, 30, 30, pace), true);
});
