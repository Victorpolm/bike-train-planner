import { DEFAULT_HILLS, uphillParameters, validateHills, type HillPreferences } from "./hills.ts";
import { fetchJson, HttpError, routingServiceInterrupted, transientFailure, waitFor } from "./http.ts";
import { beginTiming } from "./searchTiming.ts";
import { cachedCycling, cyclingKey, CYCLING_PROFILE, MAX_ENDPOINT_GAP_METRES, EXTENDED_ENDPOINT_SEARCH_METRES, EndpointSnapError, samePlace, zeroCycling, type CyclingRoute } from "./cycling.ts";
import { connectCyclingEndpoints, EndpointApproachError, parseCyclingCore, verifyCyclingEndpoints } from "./endpointWalking.ts";
import { nearestCyclingAccess, streetRoute, streetRouteUnavailable } from "./streetRouting.ts";
import { haversineKm, type Point } from "./routing.ts";
import { MAJOR_STATIONS } from "./majorStations.ts";
import { maxCyclingSpeed, validateCyclingPace, type CyclingPace } from "./cyclingPace.ts";
import { fallbackCycling } from "./cyclingFallback.ts";
import { StreetMovementError, type StreetStepEvidence } from "./streetMovement.ts";
import { applySwisstopo, simplifyTopoLine, type TopoReply } from "./swisstopo.ts";
import { chooseCyclingRoute, type RoutePreference } from "./cyclingPreferences.ts";
import { cyclingForEndpoints, endpointCoordinateTolerance, ENDPOINT_MATCH_TOLERANCE_METRES } from "./endpointAccess.ts";
import { cyclingAccessSearchMetres, parseCyclingAccessCandidates, type NearbyCyclingAccess, type NearbyCyclingAccessBySide } from "./cyclingAccessCandidates.ts";
import { parseWalkingRoute } from "./walking.ts";

const CYCLING_LIMITS = { requests: 32, timeoutMs: 25_000, phaseMs: 150_000, gapMs: 500, cacheEntries: 100, cacheMs: 30 * 60_000 };
const cache = new Map<string, { candidates: CyclingRoute[] }>();
type Located = Point & { id?: string; stopId?: string; label?: string; name?: string };
type CyclingFailureKind = "service" | "no-route" | "off-network" | "limit";
export type CyclingFailure = {
  from: Located; to: Located; kind: CyclingFailureKind; message: string;
  status?: number; providerDetail?: string;
  fallbackEvidence?: { message: string; steps: StreetStepEvidence[] };
  /** A checked bicycle core exists here; access from the selected point is
   * unverified. This is a suggestion, never an eligible journey connector. */
  nearbyAccess?: NearbyCyclingAccessBySide;
};
/** Acquisition may defer a raw path whose optimistic complete-journey bound
 * cannot improve the current result. This does not establish a missing path:
 * a later timetable prefix or an ordinary route call can admit it again. */
export type CyclingAcquisitionPolicy = { shouldCheckTerrain: (route: CyclingRoute) => boolean };
type DeferredCyclingCandidates = { key: string; from: Located; to: Located; raw: CyclingRoute[]; checked: CyclingRoute[] };
const placeName = (point: Located) => point.label || point.name || `${point.lat.toFixed(5)}, ${point.lon.toFixed(5)}`;
function explainFailure(error: unknown): Omit<CyclingFailure, "from" | "to"> {
  if (error instanceof ApproachLimitError) return { kind: "limit", message: error.message };
  if (error instanceof TerrainRouteError) return { kind: "no-route", message: error.message };
  if (error instanceof EndpointSnapError) return { kind: "off-network", message: error.message };
  const diagnostic = error instanceof HttpError ? { status: error.status, providerDetail: error.detail } : {};
  const detail = diagnostic.providerDetail ?? "";
  if (routingServiceInterrupted(error)) {
    return { ...diagnostic, kind: "service", message: "The cycling service interrupted this calculation. Please try again shortly." };
  }
  if (error instanceof Error && error.name === "TimeoutError" || /timeout|timed out|time limit/i.test(detail)) {
    return { ...diagnostic, kind: "service", message: "The cycling service ran out of time for this link. Please try again." };
  }
  if (diagnostic.status === 429) return { ...diagnostic, kind: "service", message: "The cycling service is busy. Try again later." };
  if (diagnostic.status === 400 && /(?:from|to|via[^\s]*)-position not mapped|no (?:matching|routable) (?:way|road|path).*(?:point|position)/i.test(detail)) {
    return { ...diagnostic, kind: "off-network", message: `A point could not be matched to a routable path within ${MAX_ENDPOINT_GAP_METRES} m. Check a nearby road or entrance.` };
  }
  if (diagnostic.status === 400 && /no track found|(?:start|target) island detected|routing island/i.test(detail)) {
    return { ...diagnostic, kind: "no-route", message: "The cycling service found no usable connection between these points with this bicycle profile." };
  }
  // Unknown 400 responses are service/request failures, not evidence that a
  // path does not exist. Never tell the user to move a valid pin on that basis.
  return { ...diagnostic, kind: "service", message: "The cycling service could not complete this check. Please try again." };
}
class TerrainRouteError extends Error {}
class ApproachLimitError extends Error {}
function roadProfileParameters(params: URLSearchParams, hills: HillPreferences) {
  const road = new URLSearchParams(params);
  uphillParameters(road, hills);
  road.set("profile", "fastbike");
  road.set("profile:allow_steps", "0");
  road.set("profile:allow_motorways", "0");
  road.set("profile:allow_ferries", "0");
  road.set("profile:considerTurnRestrictions", "1");
  road.delete("profile:ignore_cycleroutes");
  road.delete("profile:avoid_unsafe");
  road.delete("profile:consider_traffic");
  return road;
}
export class CyclingClient {
  readonly routes = new Map<string, CyclingRoute | null>();
  readonly trafficRoutes = new Map<string, CyclingRoute>();
  readonly hillRoutes = new Map<string, CyclingRoute>();
  /** Bounded checked paths; complete-journey policy and allowance are applied after timing. */
  readonly candidateRoutes = new Map<string, CyclingRoute[]>();
  /** Raw checked paths used only to find conservative timetable query bounds. */
  readonly acquisitionCandidates = new Map<string, CyclingRoute[]>();
  readonly collectHillAlternatives: boolean;
  readonly collectTrafficAlternatives: boolean;
  readonly warnings = new Set<string>();
  readonly failureKinds = new Set<CyclingFailureKind>();
  readonly failedLinks = new Map<string, CyclingFailure>();
  requests = 0;
  private queue: Promise<unknown> = Promise.resolve();
  private pending = new Map<string, Promise<CyclingRoute | null>>();
  private pendingPolicies = new Map<string, CyclingAcquisitionPolicy | undefined>();
  private deferredCandidates = new Map<string, DeferredCyclingCandidates>();
  private lastRequest = 0;
  private remainingMs = CYCLING_LIMITS.phaseMs;
  private cooldown = 0;
  private attempts = new Map<string, number>();
  private rejectedEndpointScopes = new Set<string>();
  signal: AbortSignal;
  readonly pace?: CyclingPace;
  private fetcher: typeof fetch;
  private gapMs: number;
  private useCache: boolean;
  private fallbackFetcher: typeof fetch | null;
  private topoRequests = 0;
  private alternativeRequests = 0;
  private endpointWalkingRequests = 0;
  private nearestAccessRequests = 0;
  private accessRecoveryRequests = 0;
  private nearestAccessReplies = new Map<string, NearbyCyclingAccess[]>();
  private endpointWalkingReplies = new Map<string, unknown>();
  private topoReplies = new Map<string, TopoReply>();
  private topoCorridors = new Map<string, TopoReply>();
  private terrainFetcher: typeof fetch | null;
  readonly followSignedRoutes: boolean;
  readonly rainMode: boolean;
  readonly routePreference?: RoutePreference;
  readonly hills: HillPreferences;
  readonly endpointApproachMinutes: number;
  constructor(signal: AbortSignal, fetcher: typeof fetch = fetch, gapMs = CYCLING_LIMITS.gapMs, useCache = true,
    fallbackFetcher: typeof fetch | null = fetcher === fetch ? fetch : null, pace?: CyclingPace, routePreference?: RoutePreference,
    terrainFetcher: typeof fetch | null = fetcher === fetch ? fetch : null, hills: HillPreferences = DEFAULT_HILLS, collectTrafficAlternatives = false, collectHillAlternatives = false, followSignedRoutes = false, rainMode = false, endpointApproachMinutes = 60) {
    if (!Number.isFinite(endpointApproachMinutes) || endpointApproachMinutes < 0) throw new Error("Invalid walking approach allowance.");
    this.endpointApproachMinutes = endpointApproachMinutes;
    this.followSignedRoutes = followSignedRoutes;
    this.rainMode = rainMode;
    this.collectTrafficAlternatives = collectTrafficAlternatives;
    this.collectHillAlternatives = collectHillAlternatives;
    validateHills(hills); this.hills = { ...hills };
    if (pace) validateCyclingPace(pace);
    this.pace = pace ? { ...pace } : undefined;
    this.routePreference = routePreference ?? (hills.mode !== "none" || followSignedRoutes || rainMode ? "fastest" : undefined);
    this.terrainFetcher = terrainFetcher;
    this.signal = signal; this.fetcher = fetcher; this.gapMs = gapMs; this.useCache = useCache;
    this.fallbackFetcher = fallbackFetcher;
  }
  private async terrainCheck(route: CyclingRoute, timeoutMs = 9500): Promise<CyclingRoute> {
    if (!this.routePreference || !this.terrainFetcher || route.blocked) return route;
    const unavailable = (note: string): CyclingRoute => ({ ...route, topoCheck: { status: "unavailable",
      matchedMetres: 0, checkedAt: new Date().toISOString(), note } });
    const points = simplifyTopoLine(route.points).map(({ lat, lon }) => ({ lat, lon }));
    const key = JSON.stringify(points), cached = this.topoReplies.get(key);
    if (cached) return applySwisstopo(route, cached);
    const corridorKey = cyclingKey(route.from, route.to), nearby = this.topoCorridors.get(corridorKey);
    if (nearby) {
      const matched = applySwisstopo(route, { ...nearby, complete: false,
        note: "This alternative was matched against the same nearby official features. Unmatched sections remain unchecked." });
      if (matched.topoCheck!.matchedMetres >= route.distanceKm * 1000 * .85) return matched;
    }
    if (this.topoRequests >= 12) return unavailable("Swisstopo search budget reached; remaining sections are unchecked.");
    if (points.length > 1500) return unavailable("This path is too detailed for the bounded swisstopo check.");
    this.topoRequests++;
    try {
      const reply = await fetchJson<TopoReply>("/api/terrain", this.signal, Math.min(9500, Math.max(1, timeoutMs)),
        (url, init) => this.terrainFetcher!(url, { ...init, method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ points }) }));
      this.signal.throwIfAborted();
      if (!Array.isArray(reply.features) || typeof reply.complete !== "boolean") throw new Error("Incomplete check");
      if (reply.complete) { this.topoReplies.set(key, reply); this.topoCorridors.set(corridorKey, reply); }
      return applySwisstopo(route, reply);
    } catch {
      this.signal.throwIfAborted();
      return unavailable("Swisstopo could not complete this check; unverified sections remain unverified.");
    }
  }
  beginPhase() { this.remainingMs = CYCLING_LIMITS.phaseMs; }
  fork(signal: AbortSignal, retainDeferred = false) {
    const next = new CyclingClient(signal, this.fetcher, this.gapMs, this.useCache, this.fallbackFetcher,
      this.pace, this.routePreference, this.terrainFetcher, this.hills, this.collectTrafficAlternatives, this.collectHillAlternatives, this.followSignedRoutes, this.rainMode, this.endpointApproachMinutes);
    // An ordinary fork may have different timetable prefixes. Drop incomplete
    // pools so a copied positive cannot hide an unchecked alternative. An
    // explicitly identical staged continuation keeps both parts together and
    // re-evaluates its raw paths against the new request's current policy.
    const deferredKeys = new Set(retainDeferred ? [] : [...this.deferredCandidates.values()].map(entry => entry.key));
    for (const [key, route] of this.routes) if (route && !deferredKeys.has(key)) next.routes.set(key, route);
    for (const [key, route] of this.trafficRoutes) if (!deferredKeys.has(key)) next.trafficRoutes.set(key, route);
    for (const [key, route] of this.hillRoutes) if (!deferredKeys.has(key)) next.hillRoutes.set(key, route);
    for (const [key, routes] of this.candidateRoutes) if (!deferredKeys.has(key)) next.candidateRoutes.set(key, routes);
    for (const [key, routes] of this.acquisitionCandidates) if (!deferredKeys.has(key)) next.acquisitionCandidates.set(key, routes);
    if (retainDeferred) for (const [key, entry] of this.deferredCandidates)
      next.deferredCandidates.set(key, { ...entry, raw: [...entry.raw], checked: [...entry.checked] });
    return next;
  }
  getCached(a: Located, b: Located) { return cachedCycling(this.routes, a, b); }
  /** Endpoints only: unchecked raw paths never enter the routing network. */
  deferredLinks(): { from: Located; to: Located }[] {
    return [...this.deferredCandidates.values()].map(({ from, to }) => ({ from, to }));
  }
  private async endpointApproach(from: Point, to: Point, timeoutMs: number) {
    const key = JSON.stringify([from.lat, from.lon, to.lat, to.lon]), cached = this.endpointWalkingReplies.get(key);
    if (cached !== undefined) return cached;
    if (!this.fallbackFetcher) throw new EndpointApproachError();
    if (this.endpointWalkingRequests >= 8 || this.requests >= CYCLING_LIMITS.requests || timeoutMs <= 0)
      throw new ApproachLimitError("Walking approach search limit reached; some endpoint paths remain unchecked.");
    this.endpointWalkingRequests++; this.requests++;
    let raw: unknown;
    try { raw = await streetRoute("foot", from, to, this.signal, Math.min(15000, timeoutMs), this.fallbackFetcher); }
    catch (error) {
      this.signal.throwIfAborted();
      if (!streetRouteUnavailable(error)) throw error;
      raw = { code: "NoRoute" };
    }
    this.endpointWalkingReplies.set(key, raw);
    return raw;
  }
  private async nearbyCandidates(point: Point, remaining: () => number): Promise<NearbyCyclingAccess[]> {
    const key = JSON.stringify([point.lat, point.lon, this.endpointApproachMinutes]);
    const cached = this.nearestAccessReplies.get(key);
    if (cached) return cached;
    if (!this.fallbackFetcher || this.endpointApproachMinutes <= 0) return [];
    if (this.nearestAccessRequests >= 2 || this.requests >= CYCLING_LIMITS.requests || remaining() <= 0)
      throw new ApproachLimitError("Nearby cycling-point checks reached the search limit; other connections may remain unchecked.");
    this.nearestAccessRequests++; this.requests++;
    let raw: unknown;
    try { raw = await nearestCyclingAccess(point, cyclingAccessSearchMetres(this.endpointApproachMinutes), this.signal,
      Math.min(5000, remaining()), this.fallbackFetcher); }
    catch (error) {
      this.signal.throwIfAborted();
      if (!streetRouteUnavailable(error)) throw error;
      raw = { code: "NoSegment" };
    }
    this.signal.throwIfAborted();
    const candidates = parseCyclingAccessCandidates(raw, point, this.endpointApproachMinutes);
    this.nearestAccessReplies.set(key, candidates);
    return candidates;
  }
  /** Check a small set of nearby anchors after a failed endpoint/connection.
   * Search distance follows the walking-time allowance. Snaps only nominate
   * candidates: directed walking geometry and a checked onward bicycle core
   * must both succeed before a complete route is returned. */
  private async recoverNearbyAccess(a: Located, b: Located, params: URLSearchParams, originalCore: CyclingRoute | undefined,
    error: unknown, remainingPhase: () => number, select: (routes: CyclingRoute[]) => CyclingRoute | null | undefined,
    nearby: NearbyCyclingAccessBySide): Promise<CyclingRoute | null> {
    if (!this.fallbackFetcher || this.endpointApproachMinutes <= 0) return null;
    const until = Date.now() + Math.min(20_000, remainingPhase());
    const remaining = () => Math.min(remainingPhase(), until - Date.now());
    const radius = cyclingAccessSearchMetres(this.endpointApproachMinutes);
    const limits = { maxMinutes: this.endpointApproachMinutes, maxAnchorDistanceMetres: radius };
    type Side = "start" | "end";
    const selected = (side: Side) => side === "start" ? a : b;
    const walking = new Map<string, { valid: boolean; minutes?: number }>();
    const walkingKey = (side: Side, point: Point) => JSON.stringify([side, point.lat, point.lon]);
    const checkWalking = async (side: Side, point: Point) => {
      const key = walkingKey(side, point), previous = walking.get(key);
      if (previous) return previous.valid;
      const p = selected(side), gap = haversineKm(p, point) * 1000;
      if (gap <= endpointCoordinateTolerance(p)) { walking.set(key, { valid: true, minutes: gap / 1000 / 4 * 60 }); return true; }
      if (gap > radius + 1e-7) { walking.set(key, { valid: false }); return false; }
      const from = side === "start" ? p : point, to = side === "start" ? point : p;
      const cached = this.endpointWalkingReplies.has(JSON.stringify([from.lat, from.lon, to.lat, to.lon]));
      if (!cached && this.requests >= CYCLING_LIMITS.requests - 1)
        throw new ApproachLimitError("Nearby walking candidates reached the search budget; some connections remain unchecked.");
      // Leave time for a bicycle-core check instead of spending the entire
      // recovery window comparing optional pedestrian candidates.
      const raw = await this.endpointApproach(from, to, Math.min(5000, remaining() - 5000));
      let valid = false, minutes: number | undefined;
      try {
        const route = parseWalkingRoute(raw, from, to);
        const residual = side === "start" ? route.startGapM : route.endGapM;
        const join = side === "start" ? route.endGapM : route.startGapM;
        valid = route.minutes <= this.endpointApproachMinutes && residual <= endpointCoordinateTolerance(p) + 1e-7
          && join <= ENDPOINT_MATCH_TOLERANCE_METRES + 1e-7;
        if (valid) minutes = route.minutes;
      } catch { /* A failed/invalid/mixed-mode pedestrian reply is not a connector. */ }
      walking.set(key, { valid, minutes });
      if (valid && nearby[side] && haversineKm(nearby[side]!.point, point) * 1000 < 1) delete nearby[side];
      return valid;
    };
    const recordNearby = (core: CyclingRoute, candidates?: Record<Side, NearbyCyclingAccess>) => {
      for (const side of ["start", "end"] as const) {
        const anchor = side === "start" ? core.points[0] : core.points.at(-1);
        if (!anchor) continue;
        const point = { lat: anchor.lat, lon: anchor.lon }, distanceM = haversineKm(selected(side), point) * 1000;
        if (distanceM <= endpointCoordinateTolerance(selected(side)) || distanceM > radius + 1e-7) continue;
        const candidate = candidates?.[side];
        if (walking.get(walkingKey(side, candidate?.point ?? point))?.valid) continue;
        const name = candidate && haversineKm(candidate.point, point) * 1000 < 1 ? candidate.name : undefined;
        if (!nearby[side] || distanceM < nearby[side]!.distanceM) nearby[side] = { point, distanceM, ...(name ? { name } : {}) };
      }
    };
    let checkedOriginal: CyclingRoute | undefined;
    if (originalCore && !originalCore.blocked) {
      if (remaining() <= 0) throw new ApproachLimitError("Nearby cycling access could not be checked within the remaining search time.");
      checkedOriginal = await this.terrainCheck(originalCore, remaining());
      this.signal.throwIfAborted();
      if (checkedOriginal.blocked) throw new TerrainRouteError("The checked cycling path has a mapped restriction; it cannot supply nearby access.");
      recordNearby(checkedOriginal);
    }
    const detail = error instanceof HttpError ? error.detail : "";
    const onlyStart = /from-position not mapped|start island/i.test(detail), onlyEnd = /to-position not mapped|target island/i.test(detail);
    const candidates: Record<Side, NearbyCyclingAccess[]> = { start: [], end: [] };
    for (const side of ["start", "end"] as const) {
      const p = selected(side), anchor = checkedOriginal ? side === "start" ? checkedOriginal.points[0] : checkedOriginal.points.at(-1) : undefined;
      const current = anchor ? { point: { lat: anchor.lat, lon: anchor.lon }, distanceM: haversineKm(p, anchor) * 1000 }
        : { point: p, distanceM: 0 };
      if ((anchor && await checkWalking(side, current.point)) || (side === "start" && onlyEnd) || (side === "end" && onlyStart)) {
        candidates[side] = [current];
      } else {
        candidates[side] = (await this.nearbyCandidates(p, remaining)).filter(candidate => !anchor || haversineKm(anchor, candidate.point) * 1000 >= 1);
      }
    }
    const pairs = candidates.start.flatMap(start => candidates.end.map(end => ({ start, end })))
      .sort((x, y) => x.start.distanceM + x.end.distanceM - y.start.distanceM - y.end.distanceM);
    const deferred: typeof pairs = [];
    const checkedPairs = new Set<string>();
    const runCore = async (pair: typeof pairs[number], allowUnverified: boolean) => {
      this.signal.throwIfAborted();
      const key = JSON.stringify([pair.start.point.lat, pair.start.point.lon, pair.end.point.lat, pair.end.point.lon]);
      if (checkedPairs.has(key)) return null;
      checkedPairs.add(key);
      if (this.accessRecoveryRequests >= 3 || this.requests >= CYCLING_LIMITS.requests || remaining() <= 0)
        throw new ApproachLimitError("Nearby cycling access was only partly checked within the search budget.");
      const delay = Math.max(0, this.gapMs - (Date.now() - this.lastRequest), this.cooldown - Date.now());
      if (delay >= remaining() || delay > 10_000) throw new ApproachLimitError("Nearby cycling access is waiting for the routing service; some candidates remain unchecked.");
      await waitFor(delay, this.signal);
      const anchorTolerance = (side: Side) => pair[side].point.lat === selected(side).lat && pair[side].point.lon === selected(side).lon
        ? endpointCoordinateTolerance(selected(side)) : ENDPOINT_MATCH_TOLERANCE_METRES;
      const request = new URLSearchParams(params);
      request.set("lonlats", `${pair.start.point.lon},${pair.start.point.lat}|${pair.end.point.lon},${pair.end.point.lat}`);
      request.set("profile:waypointCatchingRange", String(Math.max(anchorTolerance("start"), anchorTolerance("end"))));
      request.set("profile:use_dynamic_range", "0"); request.set("profile:add_beeline", "0");
      this.lastRequest = Date.now(); this.requests++; this.accessRecoveryRequests++;
      let core: CyclingRoute;
      try {
        const raw = await fetchJson<unknown>(`https://brouter.de/brouter?${request}`, this.signal,
          Math.min(CYCLING_LIMITS.timeoutMs, remaining()), this.fetcher);
        core = parseCyclingCore(raw, this.pace);
      } catch (failure) {
        this.signal.throwIfAborted();
        if (failure instanceof HttpError && failure.status === 400 && ["off-network", "no-route"].includes(explainFailure(failure).kind)) return null;
        throw failure;
      }
      const first = core.points[0], last = core.points.at(-1);
      if (!first || !last || core.blocked
        || haversineKm(first, pair.start.point) * 1000 > anchorTolerance("start") + 1e-7
        || haversineKm(last, pair.end.point) * 1000 > anchorTolerance("end") + 1e-7) return null;
      if (remaining() <= 0) throw new ApproachLimitError("Nearby cycling access was only partly checked within the search time.");
      core = await this.terrainCheck(core, remaining());
      this.signal.throwIfAborted();
      if (core.blocked) return null;
      recordNearby(core, pair);
      if (allowUnverified) return null;
      try {
        const route = await verifyCyclingEndpoints(core, a, b,
          (from, to) => this.endpointApproach(from, to, remaining()), limits);
        this.signal.throwIfAborted();
        const choice = select([route]);
        return choice ? { ...choice, alternativesChecked: 1,
          preferenceNote: "Nearby cycling access checked; other access points and cycling paths were not exhaustively compared. Bicycle handling on pedestrian approaches remains unverified." } : null;
      } catch (failure) {
        this.signal.throwIfAborted();
        if (failure instanceof EndpointApproachError) return null;
        throw failure;
      }
    };
    // Direct endpoints need no network work; establish these before an optional
    // walking check can fail. Rank the bounded candidate set by actual checked
    // walking time, so a nearby point across a barrier does not win by distance.
    for (const side of ["start", "end"] as const) for (const candidate of candidates[side])
      if (candidate.distanceM <= endpointCoordinateTolerance(selected(side))) await checkWalking(side, candidate.point);
    let explorationError: unknown;
    candidateChecks: for (const side of ["start", "end"] as const) for (const candidate of candidates[side]) {
      try { await checkWalking(side, candidate.point); }
      catch (failure) {
        this.signal.throwIfAborted(); explorationError = failure; break candidateChecks;
      }
    }
    const checked = pairs.filter(pair => {
      const valid = walking.get(walkingKey("start", pair.start.point))?.valid && walking.get(walkingKey("end", pair.end.point))?.valid;
      if (!valid) deferred.push(pair);
      return valid;
    });
    const walkMinutes = (pair: typeof pairs[number]) => walking.get(walkingKey("start", pair.start.point))!.minutes!
      + walking.get(walkingKey("end", pair.end.point))!.minutes!;
    checked.sort((x, y) => walkMinutes(x) - walkMinutes(y)
      || x.start.distanceM + x.end.distanceM - y.start.distanceM - y.end.distanceM);
    for (const pair of checked) {
      const route = await runCore(pair, false);
      if (route) return route;
    }
    // One bounded core-only check can give a useful nearby start/end suggestion
    // when the selected point itself has no verified pedestrian connection.
    if (deferred.length && !explorationError) await runCore(deferred[0], true);
    if (explorationError) throw explorationError;
    return null;
  }
  /** Explicit official-route check, with bounded endpoint approaches; never use an unrelated cycling path. */
  guidedRoute(points: readonly Point[]): Promise<CyclingRoute> {
    const task = this.queue.then(async () => {
      this.signal.throwIfAborted();
      if (points.length < 2 || points.length > 50 || points.some(p => !Number.isFinite(p.lat) || !Number.isFinite(p.lon))) throw new Error("Invalid route guides.");
      if (this.requests >= CYCLING_LIMITS.requests) throw new Error("Cycling request limit reached.");
      await waitFor(Math.max(0, this.gapMs - (Date.now() - this.lastRequest), this.cooldown - Date.now()), this.signal);
      this.lastRequest = Date.now(); this.requests++;
      const params = new URLSearchParams({ lonlats: points.map(p => `${p.lon.toFixed(6)},${p.lat.toFixed(6)}`).join("|"),
        profile: CYCLING_PROFILE, alternativeidx: "0", format: "geojson", timode: "2", "profile:processUnusedTags": "1",
        "profile:allow_steps": "0", "profile:allow_ferries": "0", "profile:allow_motorways": "0", "profile:considerTurnRestrictions": "1",
        "profile:maxSpeed": String(maxCyclingSpeed(this.pace)), "profile:waypointCatchingRange": "60" });
      const raw = await fetchJson<unknown>("https://brouter.de/brouter?" + params, this.signal, 25000, this.fetcher);
      const route = await this.terrainCheck(await connectCyclingEndpoints(raw, points[0], points.at(-1)!, this.pace,
        (from, to) => this.endpointApproach(from, to, 15000)));
      this.signal.throwIfAborted();
      if (route.blocked) throw new Error("The mapped path is not suitable for the current bicycle profile.");
      return route;
    });
    this.queue = task.catch(() => undefined); return task;
  }
  route(a: Located, b: Located, onReady?: (route: CyclingRoute) => void, policy?: CyclingAcquisitionPolicy): Promise<CyclingRoute | null> {
    if (this.signal.aborted) return Promise.reject(this.signal.reason);
    if (samePlace(a, b)) return Promise.resolve(zeroCycling(a, b));
    const key = cyclingKey(a, b);
    // Rounded geometry keys can straddle the30m boundary. In-flight, negative
    // and shared caches must retain exact endpoints as well as their semantics.
    const scopeKey = JSON.stringify([a.lat, a.lon, b.lat, b.lon, endpointCoordinateTolerance(a), endpointCoordinateTolerance(b)]);
    const equivalent = cachedCycling(this.routes, a, b);
    const deferred = this.deferredCandidates.get(scopeKey);
    if (equivalent && !deferred) { this.routes.set(key, equivalent); return Promise.resolve(equivalent); }
    if (this.rejectedEndpointScopes.has(scopeKey)) return Promise.resolve(null);
    if (this.pending.has(scopeKey)) {
      const pending = this.pending.get(scopeKey)!;
      // A scoped refusal must not become a result for a different acquisition
      // predicate (including an ordinary, unbounded route request).
      return this.pendingPolicies.get(scopeKey) === policy ? pending
        : pending.then(() => this.route(a, b, onReady, policy));
    }
    // Acquisition and terrain checks are preference-independent. Switching the
    // objective ranks the same pool instead of starting a different provider search.
    const cacheKey = "shared-candidates-v7-nearby-access|" + JSON.stringify(this.hills) + "|" + (this.routePreference ? "ranked" : "legacy") + "|" + `${scopeKey}|${this.endpointApproachMinutes}|${this.pace ? `${this.pace.flatSpeedKmh}:${this.pace.electricAssist}` : "provider"}`;
    const cached = this.useCache ? cache.get(cacheKey) : undefined;
    const ordinaryHills = this.collectHillAlternatives ? DEFAULT_HILLS : this.hills;
    const select = (candidates: CyclingRoute[]) => this.routePreference
      ? chooseCyclingRoute(candidates, this.routePreference, ordinaryHills, this.followSignedRoutes, this.rainMode) : candidates[0];
    const alternatives = (candidates: CyclingRoute[], chosen: CyclingRoute) => {
      this.acquisitionCandidates.set(key, candidates.filter(route => !route.blocked && Number.isFinite(route.minutes)).slice(0, 3));
      const admitted = [chosen];
      this.trafficRoutes.delete(key); this.hillRoutes.delete(key);
      if (this.collectTrafficAlternatives) {
        const traffic = chooseCyclingRoute(candidates, "lower-stress", ordinaryHills, this.followSignedRoutes, this.rainMode, "journey");
        if (traffic && traffic.points !== chosen.points) { this.trafficRoutes.set(key, traffic); admitted.push(traffic); }
      }
      if (this.collectHillAlternatives && this.hills.mode === "gentler") {
        const gentle = chooseCyclingRoute(candidates, this.routePreference ?? "fastest", this.hills, this.followSignedRoutes, this.rainMode, "journey");
        if (gentle && gentle.points !== chosen.points) { this.hillRoutes.set(key, gentle); admitted.push(gentle); }
      }
      // Keep the standalone selected path first, but never prune a checked
      // alternative using a percentage of this link. The solver retains path
      // preference resources and the final comparison applies the shared budget.
      for (const candidate of candidates) {
        const checked = chooseCyclingRoute([candidate], this.routePreference ?? "fastest", ordinaryHills,
          this.followSignedRoutes, this.rainMode, "journey");
        if (checked) admitted.push({ ...checked, alternativesChecked: candidates.length });
      }
      this.candidateRoutes.set(key, admitted.filter((route, index) => admitted.findIndex(r => r.points === route.points) === index).slice(0, 3));
    };
    if (!deferred && cached && cached.candidates.every(r => Date.now() - r.fetchedAt < CYCLING_LIMITS.cacheMs)) {
      const candidates = cached.candidates.map(route => cyclingForEndpoints(route, a, b)).filter((route): route is CyclingRoute => !!route);
      const chosen = select(candidates);
      if (chosen) {
        this.routes.set(key, chosen);
        alternatives(candidates, chosen);
        return Promise.resolve(chosen);
      }
    }
    const endQueue = beginTiming(this.signal, "queue"), endCycling = beginTiming(this.signal, "cycling");
    const task = this.queue.then(async () => {
      endQueue();
      this.signal.throwIfAborted();
      const started = Date.now();
      const remaining = () => this.remainingMs - Math.max(0, Date.now() - started);
      let checkedCandidates: CyclingRoute[] | undefined;
      const rawDeferred: CyclingRoute[] = [];
      const checkTerrain = async (route: CyclingRoute) => {
        this.signal.throwIfAborted();
        if (remaining() <= 0) {
          rawDeferred.push(route);
          this.failureKinds.add("limit");
          this.warnings.add("Some cycling links could not be checked within the search limit. Only checked links are used.");
          return null;
        }
        if (!route.blocked && policy && !policy.shouldCheckTerrain(route)) {
          rawDeferred.push(route); return null;
        }
        return this.terrainCheck(route, remaining());
      };
      const retainDeferred = (checked: CyclingRoute[]) => {
        if (rawDeferred.length) {
          this.deferredCandidates.set(scopeKey, { key, from: a, to: b, raw: rawDeferred, checked });
          // Provider acquisition is already limited to32 requests. Keep an
          // explicit instance-only ceiling as well; no raw geometry is shared.
          while (this.deferredCandidates.size > 40) this.deferredCandidates.delete(this.deferredCandidates.keys().next().value!);
        } else this.deferredCandidates.delete(scopeKey);
      };
      const remember = (route: CyclingRoute) => {
        if (route.source === "OSRM" && this.routePreference) route = { ...route, preference: this.routePreference,
          alternativesChecked: 1, preferenceNote: "Backup cycling service: path preferences and hill avoidance could not be compared. Elevation may be unavailable." };
        if (route.blocked) throw new TerrainRouteError("No bicycle-suitable checked path: " +
          [...new Set(route.sections.filter(s => s.mode === "blocked").flatMap(s => s.reasons ?? []))].join(" "));
        this.routes.set(key, route);
        if (!this.acquisitionCandidates.has(key)) this.acquisitionCandidates.set(key, [route]);
        if (!this.candidateRoutes.has(key)) this.candidateRoutes.set(key, [route]);
        const previous = this.failedLinks.get(key);
        if (previous) this.warnings.delete(`${placeName(a)} → ${placeName(b)}: ${previous.message}`);
        this.failedLinks.delete(key);
        this.failureKinds.clear();
        for (const failure of this.failedLinks.values()) this.failureKinds.add(failure.kind);
        if (this.useCache && !rawDeferred.length && (!this.routePreference || checkedCandidates && checkedCandidates.length >= 2)) {
          cache.delete(cacheKey); cache.set(cacheKey, { candidates: checkedCandidates ?? [route] });
          while (cache.size > CYCLING_LIMITS.cacheEntries) cache.delete(cache.keys().next().value!);
        }
        onReady?.(route);
        return route;
      };
      let params = new URLSearchParams({ lonlats: `${a.lon},${a.lat}|${b.lon},${b.lat}`, profile: CYCLING_PROFILE,
        alternativeidx: "0", format: "geojson", "profile:processUnusedTags": "1", "profile:allow_steps": this.routePreference ? "1" : "0",
        "profile:allow_ferries": "0", "profile:maxSpeed": String(maxCyclingSpeed(this.pace)),
        "profile:waypointCatchingRange": String(MAX_ENDPOINT_GAP_METRES), "profile:use_dynamic_range": "0", "profile:add_beeline": "0" });
      let widerSearch = false, roadRecovery = false;
      const footApproach = (from: Point, to: Point) => this.endpointApproach(from, to, remaining());
      let lastCore: CyclingRoute | undefined;
      const parse = (data: unknown) => {
        lastCore = parseCyclingCore(data, this.pace);
        return verifyCyclingEndpoints(lastCore, a, b, footApproach);
      };
      let fallbackEvidence: CyclingFailure["fallbackEvidence"];
      const backup = async () => {
        try {
          return await verifyCyclingEndpoints(await fallbackCycling(a, b, this.signal,
            Math.min(CYCLING_LIMITS.timeoutMs, remaining()), this.fallbackFetcher!, this.pace), a, b, footApproach);
        } catch (error) {
          if (error instanceof StreetMovementError) fallbackEvidence = { message: error.message, steps: error.evidence };
          throw error;
        }
      };
      if (this.routePreference) {
        params.set("timode", "2");
        params.set("profile:turnInstructionMode", "2");
        params.set("profile:ignore_cycleroutes", "0");
        params.set("profile:avoid_unsafe", "1");
        params.set("profile:consider_traffic", "1");
      }
      try {
        if (deferred) {
          const candidates = [...deferred.checked];
          for (const raw of deferred.raw) {
            const checked = await checkTerrain(raw);
            if (checked) candidates.push(checked);
          }
          retainDeferred(candidates);
          checkedCandidates = candidates;
          const choice = select(candidates);
          if (choice) { alternatives(candidates, choice); return remember(choice); }
          // No failed-link entry or negative cache: these paths are deferred
          // only for the current acquisition proof and may be checked later.
          if (rawDeferred.length) return null;
          const failure: CyclingFailure = { from: a, to: b, kind: "no-route",
            message: "No bicycle-suitable checked path was available after the deferred terrain checks." };
          this.rejectedEndpointScopes.add(scopeKey);
          if (!this.routes.get(key)) this.routes.set(key, null);
          this.failedLinks.set(key, failure); this.failureKinds.add(failure.kind);
          this.warnings.add(`${placeName(a)} → ${placeName(b)}: ${failure.message}`);
          return null;
        }
        for (let attempt = 0; attempt < 2; attempt++) {
          if (this.requests >= CYCLING_LIMITS.requests || remaining() <= 0) {
            this.failureKinds.add("limit");
            this.warnings.add("Some cycling links could not be checked within the search limit. Only checked links are used.");
            return null;
          }
          // One immediate retry and at most one later recheck for a failed link.
          // Permanent errors stay cached; a transient null must not poison it.
          if ((this.attempts.get(scopeKey) ?? 0) >= 3) return null;
          const delay = Math.max(0, this.gapMs - (Date.now() - this.lastRequest), this.cooldown - Date.now());
          if (delay > 10_000 || delay >= remaining()) {
            if (this.fallbackFetcher) {
              this.requests++;
              try {
                const checked = await checkTerrain(await backup());
                retainDeferred(checked ? [checked] : []);
                return checked ? remember(checked) : null;
              }
              catch { this.signal.throwIfAborted(); }
            }
            if (fallbackEvidence) {
              const failure: CyclingFailure = { from: a, to: b, kind: "service", fallbackEvidence,
                message: "The main cycling service is waiting. Backup: " + fallbackEvidence.message };
              this.failedLinks.set(key, failure); this.failureKinds.add(failure.kind);
              this.warnings.add(`${placeName(a)} → ${placeName(b)}: ${failure.message}`);
            }
            return null;
          }
          await waitFor(delay, this.signal);
          this.lastRequest = Date.now(); this.requests++;
          this.attempts.set(scopeKey, (this.attempts.get(scopeKey) ?? 0) + 1);
          try {
            const data = await fetchJson<unknown>(`https://brouter.de/brouter?${params}`, this.signal,
              Math.min(CYCLING_LIMITS.timeoutMs, remaining()), this.fetcher);
            this.signal.throwIfAborted();
            let route = await parse(data);
            let terrainChecked = false;
            if (roadRecovery && !route.endpointWalking) {
              const checked = await checkTerrain(route);
              retainDeferred(checked ? [checked] : []);
              if (!checked) return null;
              terrainChecked = true;
              route = { ...checked, preference: this.routePreference, alternativesChecked: 1,
                preferenceNote: "Recovered cycling path; comparison with other paths is incomplete." };
            } else if (this.routePreference && !route.endpointWalking) {
              // Check the primary path while the route provider computes a genuine
              // alternative. Unchosen alternatives need no second terrain request.
              const [checkedPrimary, rawAlternative] = await Promise.all([checkTerrain(route).then(primary => {
                const usable = primary && select([primary]);
                if (usable && !this.signal.aborted) remember({ ...usable,
                  preferenceNote: "Checked path available; alternative comparison is incomplete." });
                return primary;
              }), (async () => {
                if (this.alternativeRequests >= (this.hills.mode === "none" ? 6 : 12) || this.requests >= CYCLING_LIMITS.requests - 4 || remaining() <= 7000) return null;
                // Pace request starts, as on the primary path. A slow completed
                // response has already consumed this interval; do not add a
                // fresh delay before every comparison. Keep cooldowns binding.
                const delay = Math.max(0, this.gapMs - (Date.now() - this.lastRequest), this.cooldown - Date.now());
                if (delay > 10_000 || delay >= remaining()) return null;
                const alternative = roadProfileParameters(params, this.hills);
                try {
                  await waitFor(delay, this.signal); this.lastRequest = Date.now(); this.requests++; this.alternativeRequests++;
                  const timeout = 15000;
                  const alternate = await fetchJson<unknown>("https://brouter.de/brouter?" + alternative, this.signal,
                    Math.min(timeout, remaining()), this.fetcher);
                  return await parse(alternate);
                } catch (error) {
                  this.signal.throwIfAborted();
                  if (error instanceof HttpError && error.status === 429)
                    this.cooldown = Date.now() + (error.retryAfterMs ?? 60_000);
                  return null;
                }
              })()]);
              const candidates = checkedPrimary ? [checkedPrimary] : [];
              if (rawAlternative) {
                // Every objective sees the same terrain-checked candidates.
                // A discarded unsafe/slow path must not reappear on a preference switch.
                const checked = await checkTerrain(rawAlternative);
                if (checked) candidates.push(checked);
              }
              retainDeferred(candidates);
              checkedCandidates = candidates;
              const choice = select(candidates);
              if (!choice && rawDeferred.length) return null;
              if (!choice) throw new TerrainRouteError("No bicycle-suitable checked path: " +
                [...new Set(candidates.flatMap(r => r.sections.filter(s => s.mode === "blocked").flatMap(s => s.reasons ?? [])))].join(" "));
              alternatives(candidates, choice);
              route = choice; terrainChecked = true;
            }
            if (this.routePreference && route.endpointWalking) {
              const checked = terrainChecked ? route : await checkTerrain(route);
              retainDeferred(checked ? checkedCandidates ?? [checked] : []);
              if (!checked) return null;
              route = { ...checked, preference: this.routePreference, alternativesChecked: 1,
                preferenceNote: "Mapped walking approach included; alternative cycling paths were not compared. Bicycle handling on the pedestrian approach is unverified." };
            }
            return remember(route);
          } catch (error) {
            this.signal.throwIfAborted();
            // The geometrically nearest bicycle anchor may be across a barrier.
            // Reuse the existing second attempt with the other cycling profile;
            // accept it only after checking its own directed pedestrian approach.
            // This is a bounded candidate search, not a nearest-reachable guarantee.
            if (attempt === 0 && !roadRecovery && this.fallbackFetcher && error instanceof EndpointApproachError) {
              params = roadProfileParameters(params, this.hills); roadRecovery = true;
              continue;
            }
            // Only a missing endpoint triggers a wider search. Service errors,
            // disconnected islands and known restrictions retain their meaning.
            if (attempt === 0 && !widerSearch && this.fallbackFetcher
              && error instanceof HttpError && error.status === 400 && explainFailure(error).kind === "off-network") {
              widerSearch = true;
              params.set("profile:waypointCatchingRange", String(EXTENDED_ENDPOINT_SEARCH_METRES));
              continue;
            }
            // Provider centroids can fall on disconnected indoor/platform ways.
            // Retry once at the same station's existing public anchor, only
            // within the already disclosed walking-connector bound. The parsed
            // route still uses the user's original endpoints and walking time.
            if (attempt === 0 && error instanceof HttpError && error.status === 400
              && /no track found|island detected|position not mapped/i.test(error.detail)) {
              const anchor = (point: Located) => MAJOR_STATIONS.find(s => s.id === (point.id ?? point.stopId)
                && haversineKm(s, point) * 1000 <= MAX_ENDPOINT_GAP_METRES) ?? point;
              const aa = anchor(a), bb = anchor(b);
              if (haversineKm(a, aa) > .001 || haversineKm(b, bb) > .001) {
                params.set("lonlats", aa.lon + "," + aa.lat + "|" + bb.lon + "," + bb.lat);
                continue;
              }
            }
            const temporary = transientFailure(error);
            const rateLimited = error instanceof HttpError && error.status === 429;
            const delay = error instanceof HttpError && error.retryAfterMs !== null ? error.retryAfterMs : this.gapMs * 5;
            if (rateLimited) this.cooldown = Date.now() + (attempt === 0 ? delay : Math.max(delay, 60_000));
            if (temporary && this.fallbackFetcher && this.requests < CYCLING_LIMITS.requests && remaining() > 0) {
              this.requests++;
              try {
                const checked = await checkTerrain(await backup());
                retainDeferred(checked ? [checked] : []);
                return checked ? remember(checked) : null;
              }
              catch { this.signal.throwIfAborted(); }
            }
            // A failed backup (for example a route containing a ferry) must not
            // suppress the primary provider's one bounded transient retry.
            if (temporary && attempt === 0 && delay <= 10_000 && delay < remaining() && this.requests < CYCLING_LIMITS.requests) {
              // A provider computation interruption can be profile-specific.
              // Reuse the existing road candidate for this one retry, with all
              // bicycle/geometry/terrain checks and request limits unchanged.
              if (routingServiceInterrupted(error)) {
                params = roadProfileParameters(params, this.hills); roadRecovery = true;
              }
              if (!rateLimited) await waitFor(delay, this.signal);
              continue;
            }
            let nearbySearch = false;
            const nearbyAccess: NearbyCyclingAccessBySide = {};
            if (this.fallbackFetcher && this.endpointApproachMinutes > 0 && (error instanceof EndpointSnapError
              || error instanceof HttpError && error.status === 400 && ["off-network", "no-route"].includes(explainFailure(error).kind))) {
              nearbySearch = true;
              try {
                const recovered = await this.recoverNearbyAccess(a, b, params, lastCore, error, remaining, select, nearbyAccess);
                if (recovered) return remember(recovered);
              } catch (recoveryError) {
                this.signal.throwIfAborted();
                if (recoveryError instanceof HttpError && recoveryError.status === 429)
                  this.cooldown = Date.now() + (recoveryError.retryAfterMs ?? 60_000);
                error = recoveryError;
              }
            }
            const explained = explainFailure(error);
            if (explained.kind === "off-network" || explained.kind === "no-route") {
              this.rejectedEndpointScopes.add(scopeKey);
              // A failed map-pin check must not erase a valid station-coordinate link.
              if (!this.routes.get(key)) this.routes.set(key, null);
            }
            const failure = { from: a, to: b, ...explained,
              ...(fallbackEvidence ? { fallbackEvidence, message: `${explained.message} Backup: ${fallbackEvidence.message}` } : {}),
              ...(Object.keys(nearbyAccess).length ? { nearbyAccess } : {}),
              ...(nearbySearch && ["off-network", "no-route"].includes(explained.kind) ? {
                message: "No mapped walking approach to a usable cycling path was verified among the nearby candidates checked within the walking and search limits. Try a nearby path or entrance."
              } : widerSearch && explained.kind === "off-network" ? { message: "No usable approach was found within the 1 km path search. Gaps beyond the coordinate tolerance need a mapped walking connection. Try a nearby path or entrance." } : {}) };
            this.failedLinks.set(key, failure); this.failureKinds.add(failure.kind);
            this.warnings.add(`${placeName(a)} → ${placeName(b)}: ${failure.message}`);
            return null;
          }
        }
        return null;
      } finally {
        // Time spent waiting on geocoding or timetables is not cycling work.
        this.remainingMs -= Math.max(0, Date.now() - started);
      }
    });
    const measured = task.finally(() => { endQueue(); endCycling(); });
    this.pending.set(scopeKey, measured); this.pendingPolicies.set(scopeKey, policy); this.queue = measured.catch(() => undefined);
    void measured.finally(() => { this.pending.delete(scopeKey); this.pendingPolicies.delete(scopeKey); }).catch(() => undefined);
    return measured;
  }
}
