import { minimumStreetAccessMinutes } from "./acquisitionTimeBounds.ts";
import type { CyclingPace } from "./cyclingPace.ts";

/** A necessary arrival bound, not a cycling/walking eligibility decision.
 * Consider every reachable prefix and the remaining whole-journey riding
 * allowance. A later terrain check may turn riding into pushing, so raw riding
 * time alone cannot reject a route. Invalid or absent context fails open. */
export function canReachCyclingArrival(distanceKm: number, prefixes: readonly { time: number; bike: number }[],
  latestArrival: number, maxBikeMinutes: number, maxEgressMinutes: number, pace?: CyclingPace): boolean {
  if (!pace || !prefixes.length || !Number.isFinite(distanceKm) || distanceKm < 0
    || !Number.isFinite(latestArrival) || !Number.isFinite(maxBikeMinutes) || !Number.isFinite(maxEgressMinutes)) return true;
  return prefixes.some(prefix => {
    if (!Number.isFinite(prefix.time) || !Number.isFinite(prefix.bike)) return true;
    const remaining = Math.min(maxEgressMinutes, maxBikeMinutes - prefix.bike);
    return remaining >= 0 && prefix.time + minimumStreetAccessMinutes(distanceKm, remaining, pace) * 60_000 <= latestArrival + 1e-6;
  });
}
