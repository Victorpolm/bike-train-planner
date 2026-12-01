import { haversineKm, type Point } from "./routing.ts";
import { WALKING_SPEED_KMH } from "./walking.ts";

export type NearbyCyclingAccess = { point: Point; name?: string; distanceM: number };
export type NearbyCyclingAccessBySide = Partial<Record<"start" | "end", NearbyCyclingAccess>>;

/** A conservative reach derived from allowed walking time. The shared parser
 * accepts reported distance down to 0.8 of geometry length; account for that
 * tolerance here, then enforce the actual parsed pedestrian duration. */
export const cyclingAccessSearchMetres = (minutes: number) => minutes / 60 * WALKING_SPEED_KMH * 1000 / .8;

/** Keep a small, distinct candidate set. Distances are recomputed locally;
 * provider order, distance fields, names and graph membership prove no access. */
export function parseCyclingAccessCandidates(data: unknown, point: Point, minutes: number): NearbyCyclingAccess[] {
  const reply = data as { code?: string; waypoints?: { location?: unknown; name?: unknown }[] };
  if (reply?.code === "NoSegment") return [];
  if (reply?.code !== "Ok" || !Array.isArray(reply.waypoints)) throw new Error("Nearby cycling points could not be checked.");
  const radius = cyclingAccessSearchMetres(minutes);
  const candidates = reply.waypoints.flatMap(waypoint => {
    const coordinate = waypoint?.location;
    if (!Array.isArray(coordinate) || coordinate.length < 2 || typeof coordinate[0] !== "number" || typeof coordinate[1] !== "number"
      || !Number.isFinite(coordinate[0]) || !Number.isFinite(coordinate[1]) || Math.abs(coordinate[0]) > 180 || Math.abs(coordinate[1]) > 90) return [];
    const candidate = { lon: coordinate[0], lat: coordinate[1] }, distanceM = haversineKm(point, candidate) * 1000;
    if (distanceM > radius + 1e-7) return [];
    const name = typeof waypoint.name === "string" ? waypoint.name.trim().slice(0, 120) : undefined;
    return [{ point: candidate, distanceM, ...(name ? { name } : {}) }];
  }).sort((a, b) => a.distanceM - b.distanceM);
  return candidates.filter((candidate, index) => !candidates.slice(0, index)
    .some(other => haversineKm(other.point, candidate.point) * 1000 < 1)).slice(0, 3);
}
