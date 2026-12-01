import { cyclingMinutes, haversineKm, type Place, type Station } from "./routing.ts";
import type { Stop } from "./model.ts";
import { SEARCH_LIMITS } from "./searchLimits.ts";

export function candidateBands(maxMinutes: number): number[] {
  const bands: number[] = [];
  for (let minutes = 20; minutes < maxMinutes; minutes += 20) bands.push(minutes);
  return [...bands, maxMinutes];
}
/** Candidate acquisition only. Returned durations are proximity heuristics;
 * directed street routes must replace them before a real journey is usable. */
export function selectStations(stops: Stop[], point: Place, maxMinutes: number, limit = SEARCH_LIMITS.stopsPerSide): Station[] {
  const candidates = [...new Map(stops.map(s => {
    const distanceKm = point.stopId === s.id ? 0 : haversineKm(s, point);
    return [s.id, { ...s, distanceKm, bikeMinutes: cyclingMinutes(distanceKm), walkMinutes: 0, walkingRoute: undefined }] as const;
  })).values()].filter(s => s.bikeMinutes <= maxMinutes)
    .sort((a, b) => a.bikeMinutes - b.bikeMinutes || a.id.localeCompare(b.id));
  const chosen = new Map<string, Station>();
  const add = (s?: Station) => { if (s && chosen.size < limit) chosen.set(s.id, s); };
  add(candidates[0]);
  add(candidates.find(s => s.kind === "bus" || s.kind === "tram"));
  candidates.filter(s => s.kind === "train").slice(0, 2).forEach(add);
  for (const band of candidateBands(maxMinutes)) add(candidates.find(s => s.bikeMinutes > band - 20 && s.bikeMinutes <= band && !chosen.has(s.id)));
  candidates.forEach(add);
  return [...chosen.values()].sort((a, b) => a.bikeMinutes - b.bikeMinutes || a.id.localeCompare(b.id));
}
