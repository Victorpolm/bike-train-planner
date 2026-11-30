import { cyclingKey, EndpointSnapError, EXTENDED_ENDPOINT_SEARCH_METRES, parseCyclingRoute, type CyclingRoute } from "./cycling.ts";
import type { CyclingPace } from "./cyclingPace.ts";
import { haversineKm, type Point } from "./routing.ts";
import { parseWalkingRoute, type WalkingRoute } from "./walking.ts";
import { ENDPOINT_MATCH_TOLERANCE_METRES, endpointCoordinateTolerance } from "./endpointAccess.ts";
export { ENDPOINT_MATCH_TOLERANCE_METRES } from "./endpointAccess.ts";
export class EndpointApproachError extends EndpointSnapError {
  constructor() {
    super();
    this.message = "No mapped walking approach could be verified to a usable cycling path within the 1 km search and approach limits. Try another path or entrance.";
  }
}

/** A bicycle snap only identifies an anchor. It is never itself a path.
 * Gaps beyond the endpoint's coordinate tolerance need a directional pedestrian
 * route. A station coordinate may retain up to 30 m of explicitly approximate
 * access; the cycling-path anchor itself keeps the ordinary 20 m tolerance.
 * No ferry or other transport may fill a gap. */
export async function connectCyclingEndpoints(data: unknown, from: Point, to: Point, pace: CyclingPace | undefined,
  footRoute: (from: Point, to: Point) => Promise<unknown>): Promise<CyclingRoute> {
  return verifyCyclingEndpoints(parseCyclingCore(data, pace), from, to, footRoute);
}

/** Parse the returned bicycle geometry independently of a selected point's
 * walking approach; a successful core never proves that approach is usable. */
export function parseCyclingCore(data: unknown, pace?: CyclingPace): CyclingRoute {
  const features = (data as { features?: { geometry?: { type?: string; coordinates?: number[][] } }[] })?.features;
  const coordinates = features?.find(f => f.geometry?.type === "LineString")?.geometry?.coordinates;
  if (!Array.isArray(coordinates) || coordinates.length < 2) throw new Error("No usable cycling path was returned.");
  const first = coordinates[0], last = coordinates.at(-1)!;
  const a = { lon: first[0], lat: first[1] }, b = { lon: last[0], lat: last[1] };
  // Parse first: this validates every coordinate and distance before requesting connectors.
  return parseCyclingRoute(data, a, b, Date.now(), pace);
}

type EndpointApproachLimits = { maxMinutes: number; maxAnchorDistanceMetres: number; maxDistanceKm?: number };

/** Also checks backup-provider routes, whose parser alone allows larger snaps. */
export async function verifyCyclingEndpoints(core: CyclingRoute, from: Point, to: Point,
  footRoute: (from: Point, to: Point) => Promise<unknown>, limits?: EndpointApproachLimits): Promise<CyclingRoute> {
  if (core.blocked) return core; // The caller rejects this; never route around a known restriction here.
  const first = core.points[0], last = core.points.at(-1);
  if (!first || !last) return core; // The same-place route has no geometry or gap.
  const a = { lat: first.lat, lon: first.lon }, b = { lat: last.lat, lon: last.lon };
  const startGapM = haversineKm(from, a) * 1000, endGapM = haversineKm(b, to) * 1000;
  const maxAnchorDistance = limits?.maxAnchorDistanceMetres ?? EXTENDED_ENDPOINT_SEARCH_METRES;
  const maxMinutes = limits?.maxMinutes ?? 60, maxDistanceKm = limits ? limits.maxDistanceKm ?? Infinity : 3;
  if (Math.max(startGapM, endGapM) > maxAnchorDistance + 1e-7) throw new EndpointApproachError();
  const endpointWalking: { start?: WalkingRoute; end?: WalkingRoute } = {};
  const approximateStationAccess: { start?: number; end?: number } = {};
  let connectorMinutes = 0;
  for (const [side, x, y, gap] of [["start", from, a, startGapM], ["end", b, to, endGapM]] as const) {
    const tolerance = endpointCoordinateTolerance(side === "start" ? from : to);
    if (gap <= tolerance + 1e-7) {
      connectorMinutes += gap / 1000 / 4 * 60;
      if (gap > ENDPOINT_MATCH_TOLERANCE_METRES) approximateStationAccess[side] = gap;
      continue;
    }
    const raw = await footRoute(x, y);
    let route: WalkingRoute;
    try { route = parseWalkingRoute(raw, x, y); }
    catch { throw new EndpointApproachError(); }
    // A local approach must not turn into an unbounded detour. The normal
    // user's walking/pushing allowance is still applied to the whole section.
    const stationGap = side === "start" ? route.startGapM : route.endGapM;
    const pathGap = side === "start" ? route.endGapM : route.startGapM;
    if (!Number.isFinite(route.minutes) || route.minutes > maxMinutes || route.distanceKm > maxDistanceKm
      || stationGap > tolerance + 1e-7 || pathGap > ENDPOINT_MATCH_TOLERANCE_METRES) throw new EndpointApproachError();
    if (stationGap > ENDPOINT_MATCH_TOLERANCE_METRES) approximateStationAccess[side] = stationGap;
    endpointWalking[side] = route; connectorMinutes += route.minutes;
  }
  return { ...core, id: cyclingKey(from, to), from, to, startGapM, endGapM, connectorMinutes,
    endpointWalking: Object.keys(endpointWalking).length ? endpointWalking : undefined,
    approximateStationAccess: Object.keys(approximateStationAccess).length ? approximateStationAccess : undefined,
    minutes: Math.ceil((core.ridingSeconds + (core.pushingSeconds ?? 0) + (core.carryingSeconds ?? 0)) / 60 + connectorMinutes - 1e-9) };
}
