import { haversineKm, type Point } from "./routing.ts";
import { cyclingKey, type CyclingRoute } from "./cycling.ts";

/** Coordinate uncertainty, never evidence of an accessible station entrance. */
export const ENDPOINT_MATCH_TOLERANCE_METRES = 20;
export const STATION_COORDINATE_TOLERANCE_METRES = 30;
type Endpoint = Point & { id?: string; stopId?: string; name?: string; label?: string;
  bicycleAction?: unknown; bicyclePickup?: boolean; visit?: unknown; source?: string };
const swissStopRef = (id?: string) => /^(?:85\d{5}|ch:1:sloid:\d+(?::\d+)*)$/.test(id ?? "");
export function endpointCoordinateTolerance(point: Endpoint) {
  // A facility ID or an arbitrary map pin is not a transit-stop coordinate.
  // Park/collect points locate a physical bicycle, even when they have a stop ID.
  const station = !point.bicycleAction && !point.bicyclePickup && !point.visit && point.source !== "photon"
    && (swissStopRef(point.stopId) || !!point.name?.trim() && swissStopRef(point.id));
  return station ? STATION_COORDINATE_TOLERANCE_METRES : ENDPOINT_MATCH_TOLERANCE_METRES;
}
const equalCoordinates = (a: Point, b: Point) => a.lat === b.lat && a.lon === b.lon;
/** Reuse checked geometry only when BOTH current endpoints still fit. A
 * changed station coordinate can introduce a new gap/warning even if the old
 * route had none. Rebase direct gaps and their walking time without refetching.
 * A moved mapped-foot endpoint needs a fresh directional approach check because
 * its integer duration does not retain an exact unrounded movement breakdown. */
export function cyclingForEndpoints(route: CyclingRoute, from: Endpoint, to: Endpoint): CyclingRoute | null {
  const unchanged = equalCoordinates(route.from, from) && equalCoordinates(route.to, to);
  const first = route.points[0], last = route.points.at(-1);
  if (!first || !last) return unchanged ? route : null;
  const approximateStationAccess: { start?: number; end?: number } = {};
  let connectorMinutes = 0;
  for (const side of ["start", "end"] as const) {
    const point = side === "start" ? from : to;
    const oldPoint = side === "start" ? route.from : route.to;
    const cyclingAnchor = side === "start" ? first : last;
    const walking = route.endpointWalking?.[side];
    const anchor = walking ? side === "start" ? walking.points[0] : walking.points.at(-1) : cyclingAnchor;
    if (!anchor || walking && !equalCoordinates(oldPoint, point)) return null;
    const gap = haversineKm(point, anchor) * 1000;
    if (!Number.isFinite(gap) || gap > endpointCoordinateTolerance(point) + 1e-7) return null;
    if (walking) {
      const pathAnchor = side === "start" ? walking.points.at(-1) : walking.points[0];
      if (!pathAnchor || haversineKm(pathAnchor, cyclingAnchor) * 1000 > ENDPOINT_MATCH_TOLERANCE_METRES + 1e-7) return null;
    }
    if (gap > ENDPOINT_MATCH_TOLERANCE_METRES) approximateStationAccess[side] = gap;
    connectorMinutes += walking ? walking.minutes : gap / 1000 / 4 * 60;
  }
  if (unchanged) return route;
  return { ...route, id: cyclingKey(from, to), from, to,
    startGapM: haversineKm(from, first) * 1000, endGapM: haversineKm(last, to) * 1000, connectorMinutes,
    approximateStationAccess: Object.keys(approximateStationAccess).length ? approximateStationAccess : undefined,
    minutes: Math.ceil((route.ridingSeconds + (route.pushingSeconds ?? 0) + (route.carryingSeconds ?? 0)) / 60 + connectorMinutes - 1e-9) };
}
/** Keep station-coordinate acceptance out of map-pin and fixed-bicycle caches. */
export function cyclingEndpointAccessMatches(route: CyclingRoute, from: Endpoint, to: Endpoint) {
  return cyclingForEndpoints(route, from, to) !== null;
}
