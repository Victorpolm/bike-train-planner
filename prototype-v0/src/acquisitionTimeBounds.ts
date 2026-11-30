import { maxCyclingSpeed, type CyclingPace } from "./cyclingPace.ts";
import { WALKING_SPEED_KMH } from "./walking.ts";

/** A necessary elapsed-time bound for a checked bicycle/pushing approach.
 * Respect the parser's accepted geometry/distance ratio: provider distance may
 * be as low as 80% of geometry length. Direct gaps, mapped foot approaches and
 * pushing/carrying cannot be faster than the ordinary walking speed used here.
 * Keep legacy provider-only timing on its existing acquisition policy: an
 * absent pace deliberately supplies no useful bound. This is never a new
 * walking limit. */
export function minimumStreetAccessMinutes(distanceKm: number, ridingMinutes: number, pace?: CyclingPace): number {
  if (!pace || !Number.isFinite(distanceKm) || distanceKm < 0 || !Number.isFinite(ridingMinutes) || ridingMinutes < 0) return 0;
  const distanceLowerBoundKm = distanceKm * .8, speed = maxCyclingSpeed(pace);
  const riding = Math.min(ridingMinutes, distanceLowerBoundKm / speed * 60);
  return riding + Math.max(0, distanceLowerBoundKm - riding * speed / 60) / WALKING_SPEED_KMH * 60;
}
