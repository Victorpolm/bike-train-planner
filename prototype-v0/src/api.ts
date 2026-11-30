import { markRoutingChanged } from "./routingRevision.ts";
import { minimumStreetAccessMinutes } from "./acquisitionTimeBounds.ts";
import { canReachCyclingArrival } from "./cyclingAcquisitionBounds.ts";
import { JOURNEY_ALLOWANCE } from "./journeyAllowance.ts";
import { journeyClock } from "./journeyClock.ts";
import { recommend } from "./recommendations.ts";
import { departureTime } from "./realtime.ts";
import { OfficialStopClient } from "./stopIndexClient.ts";
import { swissDateTimeInput } from "./departure.ts";
import { candidateBands, selectStations } from "./stationCandidates.ts";
export { candidateBands, selectStations } from "./stationCandidates.ts";
import { walkingJourney } from "./walkingJourney.ts";
import { bicyclePossessionAtStages, hasBicycleStopActions, hasOriginBicycle, isBicyclePickup, planningWaypoints, userWaypoints } from "./bicycleAvailability.ts";
import { endpointLimitReasons } from "./emptyResults.ts";
import { requiredVisitLeg, validateRequiredStops } from "./requiredVisits.ts";
import { cyclingDurationFits } from "./cyclingDuration.ts";
import { RoutingExecutor, type RoutingExecution } from "./routingExecutor.ts";
import { refreshPublishedRoutingEvidence } from "./routingEvidenceSnapshot.ts";
import type { RoutingResults, ScopedSolutions } from "./routingRequest.ts";
import { bindSearchTiming, measureStage, searchTiming, SearchTiming, type SearchTimingReport } from "./searchTiming.ts";
import { StationTransferClient } from "./stationTransferClient.ts";
import { hillSearch, routeClimb } from "./hills.ts";
import { requestedObjectives, wantsObjective } from "./journeyObjectives.ts";
import { SearchDeadline, SEARCH_DEADLINE_MS, TERRAIN_SEARCH_DEADLINE_MS } from "./searchDeadline.ts";
import { NationalTimetableClient } from "./nationalTimetableClient.ts";
import { cyclingMinutes, haversineKm, type CyclingComparison, type Journey, type Place, type Point, type Station, type TransitLeg } from "./routing.ts";
import { WalkingClient, cachedWalking, WALKING_SPEED_KMH, walkingLimit } from "./walking.ts";
import { maxCyclingSpeed } from "./cyclingPace.ts";
import { CyclingClient, type CyclingAcquisitionPolicy } from "./cyclingClient.ts";
import { cyclingKey, cyclingEffort, cyclingFits, samePlace, type CyclingRoute } from "./cycling.ts";
import { ENDPOINT_MATCH_TOLERANCE_METRES } from "./endpointWalking.ts";
import { MAJOR_STATIONS } from "./majorStations.ts";
import { type TransportSection } from "./itinerary.ts";
import { addSections, addStationboard, readStop, type BoardJourney } from "./timetable.ts";
import { atEndpoint as ordinaryEndpoint, endpointChoices, cyclingChoices, cyclingLink, cyclingTransferLimit, endpointCyclingLimit, endpointTravelLimit, endpointIsWalking, endpointMinutes, endpointFits, journeyLegAllowed, emptyNetwork, solve, validateOptions, objectiveComparison, metrics,
  type ModelMode, type Network, type Options, type Solution, type Stop } from "./model.ts";

import { TimetableClient, swissDateParts } from "./timetableClient.ts";
import { SEARCH_LIMITS } from "./searchLimits.ts";
import { geocode, MAX_WAYPOINTS, type TransportLocation } from "./places.ts";
import type { WaypointSolution } from "./waypoints.ts";
import { bicycleLegAllowed, bicyclePermission, type BicycleEvidence } from "./bicyclePermission.ts";
import { OjpClient, addOjpConnections, applyBicycleEvidence } from "./ojpClient.ts";
import { searchSections, type SearchTimetableResponse } from "./searchTimetable.ts";
export { geocode } from "./places.ts";

export type Progress = (message: string) => void;
type ConnectionResponse = { connections?: { sections?: TransportSection[] }[]; errors?: unknown[] };

const acquisitionNetwork = (network: Network): Network => network.acquisitionCycling?.size
  ? { ...network, cyclingVariants: network.acquisitionCycling } : network;

/** Endpoint acquisition uses the possession on that side of a requested stop.
 * These scoped options never alter the actual whole-journey request. */
function possessionOptions(options: Options, withBicycle: boolean): Options {
  return { ...options, bicycleAtOrigin: withBicycle, bicyclePickup: undefined, bicycleCollectedAt: undefined,
    walkingOnly: !withBicycle };
}
function endpointPossession(points: Place[], options: Options, index: number, direction: "access" | "egress") {
  const states = bicyclePossessionAtStages(points, options);
  return states[direction === "access" ? index : Math.max(0, index - 1)];
}

/** Acquire timetables from the quickest feasible checked access, then retain
 * policy-admitted path variants for complete-journey ranking. A preferred slower path
 * must not erase a stop or a train reachable by an already known quicker path. */
function atEndpoint(stop: Stop, point: Place, network?: Network, direction: "access" | "egress" = "access", options?: Options): Station {
  if (network && options && (network.acquisitionCycling?.size || network.cyclingVariants?.size)) {
    const feasible = endpointChoices(stop, point, acquisitionNetwork(network), direction, options)
      .filter(station => endpointFits(station, options, direction));
    if (feasible.length) return feasible.sort((a, b) => endpointMinutes(a) - endpointMinutes(b) || a.bikeMinutes - b.bikeMinutes)[0];
  }
  return ordinaryEndpoint(stop, point, network, direction, options);
}

const cyclingLowerBound = (km: number, options: Options) => Math.max(0, km - walkingLimit(options) * WALKING_SPEED_KMH / 60) / maxCyclingSpeed(options.cyclingPace) * 60;
// Reserve queries for rail access: several adjacent bus stops must not consume
// every query before a farther, feasible railway station is tried.
export function selectStationPairs(origins: Station[], destinations: Station[], maxBikeMinutes: number,
  queried: ReadonlySet<string> = new Set(), limit = SEARCH_LIMITS.baselinePairs, preferClimbing = false): (readonly [Station, Station])[] {
  const pairs = origins.flatMap(a => destinations
    .filter(b => a.id !== b.id && a.bikeMinutes + b.bikeMinutes <= maxBikeMinutes).map(b => [a, b] as const))
    .sort(([a, b], [c, d]) => endpointMinutes(a) + endpointMinutes(b) - endpointMinutes(c) - endpointMinutes(d)
      || a.id.localeCompare(c.id) || b.id.localeCompare(d.id))
    .filter(([a, b]) => !queried.has(`${a.id}:${b.id}`));
  const chosen = new Map<string, readonly [Station, Station]>();
  const add = (pair?: readonly [Station, Station]) => {
    if (pair && chosen.size < limit) chosen.set(`${pair[0].id}:${pair[1].id}`, pair);
  };
  add(pairs[0]);
  if (preferClimbing) {
    const climb = ([a, b]: readonly [Station, Station]) => {
      const aa = routeClimb(a.cyclingRoute, a.bikeMinutes), bb = routeClimb(b.cyclingRoute, b.bikeMinutes);
      return aa.unknown || bb.unknown ? Infinity : aa.ascent + bb.ascent;
    };
    add([...pairs].sort((a, b) => (climb(a) === climb(b) ? 0 : climb(a) - climb(b)))[0]);
  }
  // Give local transport its own query before the railway candidates.
  const local = (s: Station) => s.kind === "bus" || s.kind === "tram";
  add(pairs.find(([a, b]) => local(a) && local(b)) ?? pairs.find(([a, b]) => local(a) || local(b)));
  for (const origin of origins.filter(s => s.kind === "train")) {
    add(pairs.find(([a, b]) => a.id === origin.id && b.kind === "train")
      ?? pairs.find(([a]) => a.id === origin.id));
  }
  for (const destination of destinations.filter(s => s.kind === "train")) {
    add(pairs.find(([a, b]) => a.kind === "train" && b.id === destination.id)
      ?? pairs.find(([, b]) => b.id === destination.id));
  }
  pairs.forEach(add);
  return [...chosen.values()];
}

async function nearby(point: Point, client: TimetableClient): Promise<Stop[]> {
  const data = await measureStage(client.signal, "stops", () => client.get<{ stations?: TransportLocation[] }>("locations", new URLSearchParams({ x: String(point.lat), y: String(point.lon) })));
  return (data?.stations ?? []).map((value): Stop | null => {
    const stop = readStop(value);
    return stop ? { ...stop, kind: value.icon ?? undefined } : null;
  }).filter((s): s is Stop => s !== null);
}

export async function findCandidateStations(point: Place, maxMinutes: number, client: TimetableClient,
  progress: Progress, expand = false): Promise<Station[]> {
  const selected: Stop[] = point.stopId ? [{ id: point.stopId, name: point.label, lat: point.lat, lon: point.lon, kind: point.kind }] : [];
  // A covered, fresh official index already contains the bounded multimode
  // catchment. Keep provider discovery for unreviewed dates/places or failures;
  // an index miss must not alter its existing cooldown or error accounting.
  if ((!point.stopId || maxMinutes > 0 || expand) && client.officialStops && client.stopDateWindow) {
    progress(`Finding stops near ${point.label}…`);
    const { from, through } = client.stopDateWindow;
    const indexed = await measureStage(client.signal, "stops", () => client.officialStops!.nearby(point, maxMinutes, from, through));
    if (indexed?.length) return selectStations([...indexed, ...selected], point, maxMinutes,
      expand ? SEARCH_LIMITS.stopsPerSide * 2 : SEARCH_LIMITS.stopsPerSide);
  }
  const stops: Stop[] = [...MAJOR_STATIONS.map(s => ({ ...s, kind: "train" })), ...selected];
  // A nearby rail hub is not evidence that local bus/tram stops are irrelevant.
  // An exact selected stop with a zero access budget needs no neighborhood query.
  if (!point.stopId || maxMinutes > 0 || expand) {
    progress(`Finding stops near ${point.label}…`);
    stops.push(...await nearby(point, client));
  }
  if (expand || !selectStations(stops, point, maxMinutes).length) {
    let probes = 0;
    for (const band of candidateBands(maxMinutes)) {
      if (band <= 20 || probes >= SEARCH_LIMITS.locationProbesPerSide) continue;
      progress(`Looking farther from ${point.label}…`);
      const radiusKm = Math.max(0, band - 10) / 4;
      const offset = radiusKm / 111.32;
      stops.push(...await nearby({ lat: point.lat + (probes % 2 ? -offset : offset), lon: point.lon }, client));
      probes++;
    }
  }
  return selectStations(stops, point, maxMinutes, expand ? SEARCH_LIMITS.stopsPerSide * 2 : SEARCH_LIMITS.stopsPerSide);
}

async function acquireConnections(network: Network, client: TimetableClient, from: Stop, to: Stop, ready: Date, boardingMinutes: number, arriveBy = false) {
  if (from.id === to.id) return;
  // The optional national feed currently implements departure queries only.
  if (client.national && !arriveBy) await client.timed(() => client.national!.add(network, from, to, ready));
  if (client.ojp) {
    // OJP adds point-to-platform access itself. Query from arrival at the station,
    // then enforce its allowance (or our fallback) in the solver, exactly once.
    const stationArrival = new Date(+ready - (arriveBy ? 0 : boardingMinutes * 60_000));
    const result = await client.timed(() => client.ojp!.connections(from, to, stationArrival, calls => client.claimRequests(calls), arriveBy));
    if (result) { addOjpConnections(network, result);
      client.stationTransfers?.seed(network, result.stationTransfers); return; }
  }
  const dt = swissDateParts(ready, arriveBy);
  if (client.publicTimetable) {
    const [year, month, day] = dt.date.split("-");
    const data = await client.get<SearchTimetableResponse>("route", new URLSearchParams({
      from: from.id, to: to.id, date: `${month}/${day}/${year}`, time: dt.time,
      num: String(SEARCH_LIMITS.connectionsPerPair), show_attributes: "1", show_coordinates: "1",
      ...(arriveBy ? { time_type: "arrival" } : {}),
    }));
    if (data) for (const sections of searchSections(data)) client.rejectedSections += addSections(network, sections);
    return;
  }
  // Omitting transportations allows the provider's train, bus, tram and other PT modes in BOTH models.
  const data = await client.get<ConnectionResponse>("connections", new URLSearchParams({
    from: from.id, to: to.id, date: dt.date, time: dt.time, limit: String(SEARCH_LIMITS.connectionsPerPair),
    ...(arriveBy ? { isArrivalTime: "1" } : {}),
  }));
  for (const connection of data?.connections ?? []) client.rejectedSections += addSections(network, connection.sections);
}

async function connections(network: Network, client: TimetableClient, from: Stop, to: Stop, ready: Date, boardingMinutes: number, arriveBy = false) {
  await measureStage(client.signal, "timetable", () => acquireConnections(network, client, from, to, ready, boardingMinutes, arriveBy));
  if (client.stationTransfers) await measureStage(client.signal, "transfers", () => client.stationTransfers!.hydrate(network, client.signal));
  markRoutingChanged(network);
}

export type SearchSession = {
  savedAt?: Date;
  evidencePending?: boolean;
  routingEvidencePending?: boolean;
  evidenceTask?: Promise<void>;
  possible?: { baseline: Solution; extended: Solution | null };
  timing?: SearchTimingReport;
  reuseRouting?: boolean;
  requestSignal?: AbortSignal;
  searchElapsedMs?: number;
  searchIncomplete?: boolean;
  /** Requested acquisition coverage; omitted legacy callers retain full search. */
  acquisitionDepth?: "initial" | "full";
  /** A successful initial search deliberately left wider alternatives unchecked. */
  moreAlternativesAvailable?: boolean;
  origin: Place; destination: Place; start: Date; options: Options; network: Network; client: TimetableClient;
  originStations: Station[]; destinationStations: Station[]; baseline: Solution; extended: Solution | null; extendedComplete?: boolean;
  confirmed?: { baseline: Solution; extended: Solution | null };
  allTransit?: { baseline: Solution; extended: Solution | null };
  waypoints?: Place[];
  waypointStations?: Station[][];
  cyclingClient?: CyclingClient;
  walkingClient?: WalkingClient;
  comparisonClient?: CyclingClient;
  comparisonEnabled?: boolean;
  cyclingComparison?: CyclingComparison | null;
  cyclingStatus?: "loading" | "ready" | "unavailable";
  cyclingTask?: Promise<void>;
  transferCyclingAttempts?: Set<string>;
  cyclingCandidatePools?: Map<string, Station[]>;
};
export function searchWarnings(session: SearchSession): string[] {
  const warnings = [...session.client.warnings, ...session.client.stationTransfers?.warnings ?? [], ...session.client.national?.warnings ?? [], ...session.client.ojp?.warnings ?? [], ...session.cyclingClient?.warnings ?? [], ...session.walkingClient?.warnings ?? [],
    ...[...session.comparisonClient?.warnings ?? []].map(w => `Cycling-only comparison — ${w}`)];
  if (session.client.rejectedSections) warnings.push("Some sections lacked usable stops or times and were excluded.");
  if (session.routingEvidencePending) warnings.push("Bicycle conditions changed. Some alternatives still need to be recalculated.");
  if ([session, session.confirmed, session.allTransit].some(s => s?.baseline.limited || s?.extended?.limited)) warnings.push("The routing search reached its label limit; some alternatives may be missing.");
  return [...new Set(warnings)];
}

export type SearchUpdate = (session: SearchSession) => void;
function stationAccessError(session: SearchSession) {
  const limits = endpointLimitReasons(session);
  if (limits.length) return limits.map(r => `${r.title}. ${r.detail}`).join(" ");
  const kinds = session.cyclingClient?.failureKinds;
  if (session.client.failures) return "The timetable service could not finish finding nearby stops. Please try again.";
  if (kinds?.has("service")) return "The cycling route service could not complete the station-access checks. Please try again; your points do not need to be exactly on a path.";
  if (kinds?.has("limit")) return "The search reached its limit while checking paths to nearby stops. Try again or choose a closer stop.";
  if (kinds?.has("off-network") || kinds?.has("no-route")) {
    const places = [!session.originStations.length && session.origin.label, !session.destinationStations.length && session.destination.label].filter(Boolean).join(" and ");
    return `No usable station-access path was found for ${places}. The path search can extend to 1 km, but gaps beyond the ${ENDPOINT_MATCH_TOLERANCE_METRES} m coordinate tolerance need a mapped walking connection. Try a nearby road, path or entrance.`;
  }
  if (endpointIsWalking(session.options, "access") && !session.originStations.length
    || endpointIsWalking(session.options, "egress") && !session.destinationStations.length)
    return "No checked walking path to or from a stop was verified in this search. The available data does not establish a walking-time cause. Try a nearby stop or search again.";
  return "No usable stop connection was verified in this search. A time-limit cause could not be established from checked paths. Try a nearby stop or search again.";
}
async function roadCandidates(session: SearchSession, point: Place, maxMinutes: number, direction: "access" | "egress" | "both",
  progress: Progress, expand = false, complete = false, scopedOptions = session.options): Promise<Station[]> {
  const walkOnly = !!scopedOptions.walkingOnly || direction !== "both" && endpointIsWalking(scopedOptions, direction);
  const endpointOptions = scopedOptions;
  // A selected stop already supplies a verified zero-length endpoint link. Get
  // its first timetable pair before nearby discovery; the complete/expanded
  // passes still acquire the full pool. Do not cache this seed as that pool, or
  // change the estimated-candidate contract when road routing is disabled.
  if (session.cyclingClient && !session.waypoints?.length && point.stopId && !complete && !expand && direction !== "both") {
    const stop = { id: point.stopId, name: point.label, lat: point.lat, lon: point.lon, kind: point.kind };
    return [atEndpoint(stop, point, session.network, direction, endpointOptions)];
  }
  const speed = walkOnly ? WALKING_SPEED_KMH : session.cyclingClient ? maxCyclingSpeed(session.options.cyclingPace) : session.options.cyclingPace?.flatSpeedKmh ?? 15;
  const pools = session.cyclingCandidatePools ??= new Map<string, Station[]>(), key = `${point.lat},${point.lon}:${maxMinutes}:${direction}:${walkOnly}`;
  const candidates = !expand && pools.has(key) ? pools.get(key)!
    : await findCandidateStations(point, (maxMinutes * speed + (walkOnly || !session.cyclingClient ? 0 : walkingLimit(session.options) * WALKING_SPEED_KMH)) / 15, session.client, progress, expand);
  pools.set(key, candidates);
  if (!session.cyclingClient && !walkOnly) return candidates
    .map(stop => atEndpoint(stop, point, session.network, direction === "egress" ? "egress" : "access", scopedOptions))
    .filter(stop => stop.bikeMinutes <= maxMinutes && (stop.walkMinutes ?? 0) <= walkingLimit(session.options));
  const result: Station[] = [];
  for (const stop of candidates) {
    progress(`Checking ${walkOnly ? "walking" : "cycling"} paths near ${point.label}…`);
    const client = walkOnly ? session.walkingClient : session.cyclingClient;
    if (direction !== "egress") await client?.route(point, stop);
    if (direction !== "access") await client?.route(stop, point);
    if (direction === "both" && session.walkingClient
      && haversineKm(point, stop) / WALKING_SPEED_KMH * 60 <= walkingLimit(session.options)) {
      await session.walkingClient.route(point, stop); await session.walkingClient.route(stop, point);
    }
    const access = atEndpoint(stop, point, session.network, "access", endpointOptions), egress = atEndpoint(stop, point, session.network, "egress", endpointOptions);
    let candidate = direction === "access" ? access : direction === "egress" ? egress : endpointMinutes(access) <= endpointMinutes(egress) ? access : egress;
    if (direction === "both" && session.options.takeBikeOnTransit === false && session.walkingClient) {
      const walkOptions = { ...session.options, walkingOnly: true };
      const walked = [atEndpoint(stop, point, session.network, "access", walkOptions), atEndpoint(stop, point, session.network, "egress", walkOptions)]
        .filter(station => (station.walkMinutes ?? Infinity) <= walkingLimit(session.options))
        .sort((a, b) => endpointMinutes(a) - endpointMinutes(b))[0];
      if (walked && endpointMinutes(walked) < endpointMinutes(candidate)) candidate = walked;
    }
    if (candidate.bikeMinutes <= maxMinutes && (candidate.walkMinutes ?? 0) <= (walkOnly ? maxMinutes : walkingLimit(session.options))) {
      result.push(candidate);
      // One verified access and egress suffice to query and publish a first trip.
      // Check the rest after that first timetable response, not before it.
      if (!complete && !expand) break;
    }
  }
  // A short straight-line candidate can require a long road detour. Try the
  // expanded local pool before treating the first four checks as no access.
  if (!result.length && !expand && maxMinutes > 0 && !session.client.failures
    && !session.cyclingClient?.failureKinds.has("limit") && !session.cyclingClient?.failureKinds.has("service"))
    return roadCandidates(session, point, maxMinutes, direction, progress, true, complete, scopedOptions);
  return result.sort((a, b) => endpointMinutes(a) - endpointMinutes(b));
}

/** A validated primary path may become usable before optional comparisons end.
 * Publish through the normal scoped solver, and handle refresh errors outside
 * the provider callback so cancellation/solver failures cannot become route
 * failures. The same executor guards concurrent evidence/geometry revisions. */
async function cyclingWithReadyRefresh(client: CyclingClient, from: Point, to: Point, updated: () => void | Promise<void>, policy?: CyclingAcquisitionPolicy) {
  const refreshes: Promise<void>[] = [];
  let failed = false, failure: unknown;
  const onReady = () => {
    if (client.signal.aborted) return;
    try {
      const result = updated();
      if (result) refreshes.push(Promise.resolve(result).catch(error => { failed = true; failure = error; }));
    } catch (error) { failed = true; failure = error; }
  };
  const route = await client.route(from, to, onReady, policy);
  await Promise.all(refreshes);
  if (failed) throw failure;
  return route;
}

/** Every offered objective/refinement shares a maximum two-hour arrival
 * allowance. A confirmed incumbent therefore supplies a conservative cutoff,
 * even if a future faster reference has a different actual travel duration.
 * Recompute against current labels/evidence: this is not a negative path cache.
 * Arrival searches, via stages and legacy provider timing keep their old path. */
function terminalCyclingPolicy(session: SearchSession, stop: Stop): CyclingAcquisitionPolicy | undefined {
  if (session.options.arriveBy || session.waypoints?.length || !session.options.cyclingPace) return;
  return { shouldCheckTerrain: route => {
    if (session.evidencePending) return true;
    const { options } = session;
    const confirmed = [session.confirmed?.baseline, session.confirmed?.extended]
      .flatMap(solution => solution?.journeys ?? []);
    const incumbent = objectiveComparison(confirmed, options).fastest;
    if (!incumbent) return true;
    // Do not prune against an incumbent whose own pending optional check can
    // invalidate its access. Later timetable changes are reconsidered below.
    if (session.client.ojp?.pendingBicycleInvestigations(session.network, incumbent.transitLegs).length) return true;
    const solutions = options.bicycleScope ? [session.baseline, session.extended]
      : [session.possible?.baseline, session.possible?.extended, session.confirmed?.baseline,
        session.confirmed?.extended, session.allTransit?.baseline, session.allTransit?.extended];
    const prefixes = solutions.flatMap(solution => solution?.reachable ?? [])
      .filter(label => label.stop === stop.id && label.boardings > 0 && !label.needsTransit);
    const latest = +journeyClock(incumbent, options.boardingMinutes).arrival + JOURNEY_ALLOWANCE.maximumMinutes * 60_000;
    return canReachCyclingArrival(route.distanceKm, prefixes, latest, options.maxBikeMinutes,
      endpointCyclingLimit(options, "egress"), options.cyclingPace);
  } };
}

async function cyclingUpdate(session: SearchSession, extended: boolean, publish: SearchUpdate) {
  await refresh(session, extended, publish);
  // A newly useful finish can create an exact bus section needing evidence.
  // Start its bounded check now, while independent route work continues.
  startBicycleEvidence(session, extended, publish);
}

async function reconsiderDeferredCycling(session: SearchSession, extended: boolean, publish: SearchUpdate) {
  const client = session.cyclingClient;
  if (!client || session.options.arriveBy || session.waypoints?.length) return;
  for (const link of client.deferredLinks()) {
    if (!samePlace(session.destination, link.to)) continue;
    const id = link.from.id ?? link.from.stopId;
    const colocated = [...session.network.stops.values()].filter(s => samePlace(s, link.from));
    const stop = id ? session.network.stops.get(id) : colocated.length === 1 ? colocated[0] : undefined;
    // A co-located stop with another identity may have different reachable
    // labels. Without a unique match, reconsider normally without pruning.
    await cyclingWithReadyRefresh(client, link.from, link.to, () => cyclingUpdate(session, extended, publish), stop ? terminalCyclingPolicy(session, stop) : undefined);
  }
}

async function settleCyclingEvidence(session: SearchSession, extended: boolean, publish: SearchUpdate) {
  // Published copies can retain old solution arrays while an evidence task
  // mutates their shared graph. Re-solve before consulting an arrival bound.
  // A recovered finish may start another check, within the same four-call cap.
  for (let pass = 0; pass <= 4; pass++) {
    await session.evidenceTask;
    session.evidencePending = false;
    await refresh(session, extended, publish);
    const previousEvidence = session.evidenceTask;
    await reconsiderDeferredCycling(session, extended, publish);
    if (session.evidenceTask === previousEvidence) break;
  }
  await session.evidenceTask;
}

async function prepareObservedWalking(session: SearchSession, progress: Progress, updated: () => void | Promise<void>, maxPerEnd: number) {
  if (!session.walkingClient) return;
  const points = [session.origin, ...session.waypoints ?? [], session.destination];
  const limit = walkingLimit(session.options);
  const edges = [...session.network.edges.values()].filter(e => journeyLegAllowed(e.leg, session.options, false));
  for (let index = 0; index < points.length; index++) for (const direction of ["access", "egress"] as const) {
    if (index === 0 && direction === "egress" || index === points.length - 1 && direction === "access") continue;
    const scoped = possessionOptions(session.options, endpointPossession(points, session.options, index, direction));
    if ((index === 0 || index === points.length - 1) && !endpointIsWalking(scoped, direction)) continue;
    const ids = new Set(edges.map(e => direction === "access" ? e.from : e.to));
    const point = points[index];
    const stops = [...session.network.stops.values()].filter(s => ids.has(s.id) && haversineKm(s, point) / WALKING_SPEED_KMH * 60 <= limit)
      .sort((a, b) => haversineKm(a, point) - haversineKm(b, point)).slice(0, maxPerEnd);
    for (const stop of stops) {
      progress(`Checking a walking path at ${stop.name}…`);
      await session.walkingClient.route(direction === "access" ? point : stop, direction === "access" ? stop : point);
      await updated();
    }
  }
}

async function prepareObservedCycling(session: SearchSession, progress: Progress, updated: () => void | Promise<void>, maxPerEnd: number,
  preparation: { destinationOnly?: boolean; destinationChecksUsed?: number } = {}): Promise<number> {
  if (!session.cyclingClient) return 0;
  const { network, cyclingClient, options } = session;
  const usable = [...network.edges.values()].filter(e => journeyLegAllowed(e.leg, { ...options, bicycleScope: options.bicycleScope ?? "all-transit" }, true));
  const boarding = new Set(usable.filter(e => e.leg.mode === "transit").map(e => e.from));
  const arrival = new Set(usable.map(e => e.to));
  const points = [session.origin, ...session.waypoints ?? [], session.destination];
  // A distant origin approach cannot help this acquired graph if it misses
  // every observed vehicle departure, even allowing onward timetable walks.
  // Recompute on each acquisition pass; deferred links are not failed/cached.
  // Keep arrival searches, via stages and legacy provider timing unchanged.
  const lastObservedDeparture = !options.arriveBy && !session.waypoints?.length && options.cyclingPace
    ? usable.reduce((last, edge) => {
      const departure = edge.leg.mode === "transit" ? departureTime(edge.leg)?.getTime() : undefined;
      return departure !== undefined && Number.isFinite(departure) ? Math.max(last, departure) : last;
    }, -Infinity) : Infinity;
  let checked = 0;
  // Once an exact origin already reaches transit without a cycling approach,
  // check destination finishes before potentially long alternative approaches.
  // This only schedules the same bounded work; it adds no walking/riding cap.
  const pointOrder = points.map((_, index) => index);
  if (!session.waypoints?.length && session.origin.stopId && boarding.has(session.origin.stopId)) pointOrder.reverse();
  for (const index of pointOrder) {
    if (preparation.destinationOnly && index !== points.length - 1) continue;
    const point = points[index];
    for (const direction of ["access", "egress"] as const) {
      if (index === 0 && direction === "egress" || index === points.length - 1 && direction === "access") continue;
      if (!endpointPossession(points, options, index, direction)) continue;
      const limit = endpointCyclingLimit(possessionOptions(options, true), direction);
      const remainingChecks = Math.max(0, maxPerEnd - (index === points.length - 1 && direction === "egress" ? preparation.destinationChecksUsed ?? 0 : 0));
      if (!remainingChecks) continue;
      let candidates = [...network.stops.values()].filter(s => (direction === "access" ? boarding : arrival).has(s.id)
        && !samePlace(s, point) && !network.cycling!.has(cyclingKey(direction === "access" ? point : s, direction === "access" ? s : point))
        && (index !== 0 || direction !== "access" || +session.start + minimumStreetAccessMinutes(haversineKm(s, point), limit, options.cyclingPace) * 60_000 <= lastObservedDeparture + 1e-6)
        && cyclingLowerBound(haversineKm(s, point), options) <= limit)
        .sort((a, b) => haversineKm(a, point) - haversineKm(b, point));
      const selected = new Map<string, Stop>();
      const add = (stop?: Stop) => { if (stop && selected.size < 4) selected.set(stop.id, stop); };
      // A train exit can be farther from the destination than four bus stops,
      // yet avoid a whole boarding. Check both arrival and boarding objectives.
      if (direction === "egress" && index === points.length - 1 && !session.waypoints?.length) {
        const allowed = new Set(candidates.map(s => s.id));
        const labels = (options.bicycleScope ? [session.baseline, session.extended] : [session.allTransit?.baseline, session.allTransit?.extended, session.confirmed?.baseline])
          .flatMap(solution => solution?.reachable ?? [])
          .filter(l => l.boardings > 0 && !l.needsTransit && allowed.has(l.stop)
            && l.bike + cyclingLowerBound(haversineKm(network.stops.get(l.stop)!, point), options) <= options.maxBikeMinutes);
        const finish = (l: typeof labels[number]) => l.time + haversineKm(network.stops.get(l.stop)!, point) / maxCyclingSpeed(session.options.cyclingPace) * 3_600_000;
        // Refine unchecked exits instead of repeatedly choosing the same four.
        // Lower bounds prioritize checks; final ranking uses routed cycling time.
        const unchecked = labels.filter(l => {
          const stop = network.stops.get(l.stop)!;
          return !samePlace(stop, point) && !network.cycling!.has(cyclingKey(stop, point));
        });
        if (hillSearch(options)) add(network.stops.get([...unchecked].sort((a, b) => a.climb.unknown - b.climb.unknown
          || a.climb.ascent - b.climb.ascent || finish(a) - finish(b))[0]?.stop ?? ""));
        add(network.stops.get([...unchecked].sort((a, b) => finish(a) - finish(b) || a.boardings - b.boardings)[0]?.stop ?? ""));
        add(network.stops.get([...unchecked].sort((a, b) => a.boardings - b.boardings || finish(a) - finish(b))[0]?.stop ?? ""));
        const reachable = new Set(labels.map(l => l.stop));
        candidates = candidates.filter(s => reachable.has(s.id));
      }
      add(candidates[0]);
      const rail = new Set(usable.filter(e => /^(?:IC|ICN|IR|RE|R|S|TGV|EC|ICE|RJ|RJX|NJ|PE|EXT)\d*$/i.test(e.leg.category ?? ""))
        .flatMap(e => [e.from, e.to]));
      candidates.filter(s => s.kind === "train" || rail.has(s.id)).slice(0, 2).forEach(add);
      candidates.forEach(add);
      const stops = [...selected.values()];
      // The initial readiness pass checks short endpoint links first. A distant
      // early rail exit can have an optimistic lower bound but exceed the real
      // cycling limit (as Thalwil did in the reported Luzern–Jona search).
      if (maxPerEnd === 1) stops.sort((a, b) => haversineKm(a, point) - haversineKm(b, point));
      let attempted = 0;
      for (const stop of stops) {
        const from = direction === "access" ? point : stop, to = direction === "access" ? stop : point;
        if (network.cycling!.has(cyclingKey(from, to)) || samePlace(from, to)) continue;
        if (attempted >= remainingChecks) break;
        attempted++; checked++;
        progress(`Checking the cycling link at ${stop.name}…`);
        await cyclingWithReadyRefresh(cyclingClient, from, to, updated,
          direction === "egress" && index === points.length - 1 ? terminalCyclingPolicy(session, stop) : undefined);
        // Publish each completed link and refresh reachability before choosing
        // egress links. A slower optional check must not hide a usable journey.
        await updated();
      }
    }
  }
  return checked;
}
// End-to-end queries can omit an earlier train when its onward bus is hours
// later. Probe rail exits at the original ready time, before routing long rides.
function railExitCandidates(session: SearchSession): Stop[] {
  const { network, destination, origin, options } = session;
  const ids = new Set([...network.edges.values()].filter(e => /^(?:IC|ICN|IR|RE|R|S|TGV|EC|ICE|RJ|RJX|NJ|PE|EXT)\d*$/i.test(e.leg.category ?? ""))
    .flatMap(e => [e.from, e.to]));
  const limit = endpointTravelLimit(options, "egress"), speed = endpointIsWalking(options, "egress") ? WALKING_SPEED_KMH : maxCyclingSpeed(options.cyclingPace);
  const stops = [...network.stops.values()].filter(s => ids.has(s.id) && !samePlace(s, origin)
    && haversineKm(s, destination) < haversineKm(origin, destination)
    && (endpointIsWalking(options, "egress") ? haversineKm(s, destination) / speed * 60 : cyclingLowerBound(haversineKm(s, destination), options)) <= limit)
    .sort((a, b) => haversineKm(a, destination) - haversineKm(b, destination));
  const major = new Set(MAJOR_STATIONS.map(s => s.id));
  return [...new Map([stops.find(s => major.has(s.id)), ...stops].filter((s): s is Stop => !!s).map(s => [s.id, s])).values()];
}

async function prepareWaypointTransfers(session: SearchSession, progress: Progress) {
  if (!session.cyclingClient || !session.waypoints?.length || cyclingTransferLimit(session.options, "extended") === 0 || session.options.maxIntermediateMinutes <= 0) return;
  const { network, options, cyclingClient } = session;
  const attempts = session.transferCyclingAttempts ??= new Set<string>();
  const usable = [...network.edges.values()].filter(e => bicycleLegAllowed(e.leg, options.busPreference, "all-transit"));
  const origins = [...new Set(usable.map(e => e.to))].map(id => network.stops.get(id)!);
  const destinations = [...new Set(usable.filter(e => e.leg.mode === "transit").map(e => e.from))].map(id => network.stops.get(id)!);
  const pairs = origins.flatMap(a => destinations.filter(b => a.id !== b.id && haversineKm(a, b) > .001
    && cyclingLowerBound(haversineKm(a, b), options) <= options.maxIntermediateMinutes).map(b => [a, b] as const))
    .sort(([a, b], [c, d]) => haversineKm(a, b) - haversineKm(c, d));
  for (const [a, b] of pairs) {
    const key = cyclingKey(a, b);
    if (attempts.size >= 4 * cyclingTransferLimit(options, "extended")) break;
    if (attempts.has(key) || network.cycling!.has(key)) continue;
    attempts.add(key); progress(`Checking a cycling transfer between ${a.name} and ${b.name}…`);
    await cyclingClient.route(a, b);
  }
}
async function refreshRoads(session: SearchSession, extended: boolean, publish: SearchUpdate, progress: Progress, maxPerEnd = 4, destinationChecksUsed = 0) {
  await refresh(session, extended, publish);
  startBicycleEvidence(session, extended, publish);
  const updated = () => cyclingUpdate(session, extended, publish);
  await prepareObservedCycling(session, progress, updated, maxPerEnd, { destinationChecksUsed });
  await prepareObservedWalking(session, progress, updated, maxPerEnd);
  if (extended) await prepareWaypointTransfers(session, progress);
  await refresh(session, extended, publish);
}
function startCyclingComparison(session: SearchSession, publish: SearchUpdate, fetcher?: typeof fetch, gapMs?: number, enabled = true) {
  const ordered = [session.origin, ...session.waypoints ?? [], session.destination];
  if (hasBicycleStopActions(ordered) || !hasOriginBicycle(session.options) || session.options.cyclingFinished) {
    // A bicycle-only reference must not bypass a requested collection or leave.
    // Acquire each direct stage in its actual mode so street-only stages can
    // connect the shared search before/after a transit stage.
    const possession = bicyclePossessionAtStages(ordered, session.options);
    session.cyclingComparison = null;
    session.cyclingStatus = "unavailable";
    session.cyclingTask = (async () => {
      for (let i = 1; i < ordered.length; i++) {
        if (possession[i - 1] && !session.options.cyclingFinished) await session.cyclingClient?.route(ordered[i - 1], ordered[i]);
        if ((!possession[i - 1] || session.options.cyclingFinished || session.options.cyclingPosition !== "anywhere") && session.walkingClient
          && haversineKm(ordered[i - 1], ordered[i]) / WALKING_SPEED_KMH * 60 <= walkingLimit(session.options))
          await session.walkingClient.route(ordered[i - 1], ordered[i]);
        if (!session.client.signal.aborted) await refresh(session, false, publish);
      }
    })();
    return;
  }
  const points = [session.origin, ...userWaypoints(session.waypoints ?? []), session.destination];
  let walkingTask: Promise<void> | undefined;
  if (session.options.walkingOnly && session.walkingClient) {
    walkingTask = (async () => {
      for (let i = 1; i < points.length; i++) if (haversineKm(points[i - 1], points[i]) / WALKING_SPEED_KMH * 60 <= walkingLimit(session.options))
        await session.walkingClient!.route(points[i - 1], points[i]);
      if (!session.client.signal.aborted) await refresh(session, false, publish);
    })().catch(() => {});
  }
  if (!enabled) { session.cyclingTask = walkingTask; return; }
  // One separate serial stream keeps a long bicycle-only route from blocking
  // short station access. Transit and cycling cards publish independently.
  const client = session.comparisonClient ?? new CyclingClient(session.client.signal, fetcher, gapMs, !fetcher, undefined, session.options.cyclingPace, session.options.cyclingRoutePreference, undefined, session.options.hills, false, session.options.hills?.mode === "gentler", session.options.followSignedRoutes, session.options.rainMode, Math.min(walkingLimit(session.options), session.options.horizonMinutes));
  session.comparisonClient = client;
  const publishAvailable = () => {
    const routes = points.slice(1).map((point, i) => client.getCached(points[i], point));
    if (!routes.every((route): route is CyclingRoute => !!route)) return;
    session.cyclingComparison = timeCyclingComparison(session, {
      stops: points.slice(1, -1).flatMap((p, i) => p.visit ? [{ afterRoute: i, visit: p.visit }] : []),
      distanceKm: routes.reduce((sum, r) => sum + r.distanceKm, 0), minutes: routes.reduce((sum, r) => sum + r.minutes, 0)
        + points.slice(1, -1).reduce((sum, p) => sum + (p.visit?.minutes ?? 0), 0),
      arrival: new Date(session.start.getTime() + routes.reduce((sum, r) => sum + r.minutes, 0) * 60_000), routes,
    });
    if (session.cyclingComparison) {
      let at = +(session.cyclingComparison.departure ?? session.start);
      for (let i = 0; i < routes.length; i++) {
        at += routes[i].minutes * 60000;
        if (points[i + 1].visit) {
          const visit = requiredVisitLeg(points[i + 1], at);
          if (!visit) { session.cyclingComparison = null; break; }
          at = +visit.arrival!;
        }
      }
    }
    session.cyclingStatus = session.cyclingComparison ? "ready" : "unavailable";
    if (!session.client.signal.aborted) publish({ ...session });
  };
  session.cyclingTask = (async () => {
    for (let i = 1; i < points.length; i++) {
      const ready = (route: CyclingRoute) => {
        session.network.cycling?.set(cyclingKey(points[i - 1], points[i]), route);
        publishAvailable();
      };
      const route = await client.route(points[i - 1], points[i], ready);
      if (route) ready(route);
    }
    if (!session.cyclingComparison) {
      session.cyclingComparison = null; session.cyclingStatus = "unavailable";
      if (!session.client.signal.aborted) publish({ ...session });
    }
  })().catch(() => { session.cyclingStatus = session.cyclingComparison ? "ready" : "unavailable"; });
  if (walkingTask) session.cyclingTask = Promise.all([session.cyclingTask, walkingTask]).then(() => {});
}
function timeCyclingComparison(session: SearchSession, cycling: CyclingComparison): CyclingComparison {
  const departure = session.options.arriveBy ? new Date(Date.parse(session.options.arriveBy) - cycling.minutes * 60_000) : session.start;
  return { ...cycling, departure, arrival: new Date(+departure + cycling.minutes * 60_000),
    outsideTimeWindow: +departure < +session.start || cycling.minutes > session.options.horizonMinutes };
}
const refreshExecutors = new WeakMap<Network, RoutingExecutor>();
const analysisExecutors = new WeakMap<Network, RoutingExecutor>();
function timedSolve<T>(signal: AbortSignal, operation: () => T, count = 1): T {
  const timing = searchTiming(signal);
  if (!timing) return operation();
  timing.solve(count); return timing.sync("solving", operation);
}
function refresh(session: SearchSession, extended: boolean, publish: SearchUpdate, signal = session.client.signal): void | Promise<void> {
  // Evidence can invalidate an already published answer before the asynchronous
  // solve finishes. Keep that snapshot conservative even if cancellation wins.
  if (refreshPublishedRoutingEvidence(session)) publish({ ...session });
  if (session.cyclingClient) {
    const variants = session.cyclingClient.candidateRoutes;
    // Also accept older/partially acquired clients retaining only goal winners.
    for (const routes of [session.cyclingClient.trafficRoutes, session.cyclingClient.hillRoutes]) {
      for (const [key, route] of routes) {
        const current = variants.get(key) ?? [];
        if (!current.some(candidate => candidate.points === route.points) && current.length < 3)
          variants.set(key, [...current, route]);
      }
    }
    session.network.cyclingVariants = variants;
    session.network.acquisitionCycling = session.cyclingClient.acquisitionCandidates;
  }
  const timing = searchTiming(signal);
  let executor = refreshExecutors.get(session.network);
  if (!executor) { executor = new RoutingExecutor(); refreshExecutors.set(session.network, executor); }
  const apply = (results: RoutingResults) => {
    // Consumers such as later departures filter their published solution arrays.
    // Keep the cached containers private, preserving shared-scope aliases.
    const copies = new Map<Solution, Solution>();
    const copy = (solution: Solution | null) => {
      if (!solution) return null;
      let result = copies.get(solution);
      if (!result) { result = { ...solution, journeys: [...solution.journeys], reachable: [...solution.reachable] }; copies.set(solution, result); }
      return result;
    };
    const scopedCopy = (scope: ScopedSolutions): ScopedSolutions => ({ baseline: copy(scope.baseline)!, extended: copy(scope.extended) });
    session.possible = scopedCopy(results.possible); session.confirmed = scopedCopy(results.confirmed); session.allTransit = scopedCopy(results.allTransit);
    const chosen = session.options.bicycleScope === "confirmed" ? session.confirmed : session.options.bicycleScope === "all-transit" ? session.allTransit : session.possible;
    session.baseline = chosen.baseline; session.extended = chosen.extended;
    session.routingEvidencePending = false;
    publish({ ...session });
  };
  const execution = executor.run({ network: session.network, origin: session.origin, destination: session.destination,
    start: session.start, options: session.options, waypoints: session.waypoints, extended }, signal, session.reuseRouting !== false);
  const accept = (result: RoutingExecution) => { signal.throwIfAborted(); timing?.refresh(result.reused); apply(result.results); };
  return execution instanceof Promise ? execution.then(accept) : accept(execution);
}

/** Frontier analyses share the Worker implementation but retain their raw
 * single-mode results and independent resource constraints. */
async function analyzeRouting(session: SearchSession, points: Place[], options: Options, mode: ModelMode, forceWaypoints = false) {
  let executor = analysisExecutors.get(session.network);
  if (!executor) { executor = new RoutingExecutor(); analysisExecutors.set(session.network, executor); }
  const result = await executor.run({ network: session.network, origin: points[0], destination: points[points.length - 1],
    waypoints: points.slice(1, -1), start: session.start, options, extended: false, analysis: { mode, forceWaypoints } },
    session.client.signal, false);
  return [result.results.possible.baseline, result.results.confirmed.baseline, result.results.allTransit.baseline];
}
// Dependency injection keeps the actual async acquisition flow testable without live HTTP.
export function updateBicycleEvidence(session: SearchSession, leg: TransitLeg, evidence: BicycleEvidence, publish: SearchUpdate) {
  applyBicycleEvidence(session.network, leg, evidence);
  if (refreshPublishedRoutingEvidence(session)) publish({ ...session });
  const signal = session.requestSignal ?? session.client.signal;
  if (!signal.aborted) return refresh(session, !!session.extended, publish, signal);
}

/** Optional evidence follows the first materialized route and never becomes
 * permission merely because it is pending. The same search deadline applies. */
function startBicycleEvidence(session: SearchSession, extended: boolean, publish: SearchUpdate) {
  const { client, options, network } = session, ojp = client.ojp;
  if (!ojp || session.evidencePending || client.signal.aborted || options.walkingOnly || options.takeBikeOnTransit === false) return;
  ojp.setBicycleInvestigationLimit(Math.min(4, options.maxBoardings));
  const select = (): { id?: string; legs: TransitLeg[] } | undefined => {
    const solutions = [session.possible?.baseline, session.possible?.extended, session.baseline, session.extended,
      session.confirmed?.baseline, session.confirmed?.extended];
    const journeys = [...new Map(solutions.flatMap(solution => solution?.journeys ?? []).map(journey => [journey.id, journey])).values()]
      .sort((a, b) => a.totalMinutes - b.totalMinutes);
    const candidates = journeys.map(journey => ({ id: journey.id, legs: journey.transitLegs
      .filter(leg => leg.mode === "transit" && leg.bicycleOnBoard !== false) }))
      .filter(candidate => candidate.legs.length && candidate.legs.every(leg => bicyclePermission(leg) !== "prohibited"))
      .map(candidate => ({ ...candidate, pending: ojp.pendingBicycleInvestigations(network, candidate.legs) }))
      .filter(candidate => candidate.pending.length);
    // Finish one competitive journey when its remaining evidence fits. Do not
    // spend one lookup on each of many alternatives while confirming none.
    const chosen = candidates.find(candidate => ojp.pendingBicycleInvestigationCost(network, candidate.legs) <= ojp.remainingBicycleInvestigations
      && candidate.legs.every(leg => bicyclePermission(leg) !== "uncertain" || !!leg.ojp)) ?? candidates[0];
    if (chosen) return { id: chosen.id, legs: [...chosen.legs].sort((a, b) => Number(bicyclePermission(b) === "uncertain") - Number(bicyclePermission(a) === "uncertain")) };
    if (journeys.length) return undefined;
    const fallback = [...network.edges.values()].map(edge => edge.leg)
      .filter(leg => leg.mode === "transit" && journeyLegAllowed(leg, { ...options, bicycleScope: "allow-uncertain" }, true))
      .sort((a, b) => +(a.departure ?? 0) - +(b.departure ?? 0));
    return { legs: ojp.pendingBicycleInvestigations(network, fallback).slice(0, 2) };
  };
  const initial = select();
  if (!initial || !ojp.hasBicycleInvestigations(network, initial.legs)) return;
  session.evidencePending = true;
  publish({ ...session });
  session.evidenceTask = measureStage(client.signal, "timetable", async () => {
    while (!client.signal.aborted && ojp.remainingBicycleInvestigations > 0) {
      const selected = select();
      if (!selected || !ojp.hasBicycleInvestigations(network, selected.legs)) break;
      const before = ojp.remainingBicycleInvestigations;
      await ojp.investigateBicycles(network, calls => client.claimRequests(calls), selected.legs, async () => {
        if (client.signal.aborted) return false;
        await refresh(session, extended, publish);
        // A ban can make the leading journey infeasible. Reconsider a different
        // candidate instead of spending the remaining budget on that dead end.
        return !selected.id || [...session.possible?.baseline.journeys ?? [], ...session.possible?.extended?.journeys ?? []]
          .some(journey => journey.id === selected.id);
      });
      if (before === ojp.remainingBicycleInvestigations || !selected.id) break;
    }
  }).catch(() => {
    if (!client.signal.aborted) client.warnings.add("Some bicycle conditions could not be checked. Unverified access remains unverified.");
  }).finally(async () => {
    session.evidencePending = false;
    if (!client.signal.aborted) await refresh(session, extended, publish);
  });
}

const INITIAL_CATEGORIES: Record<string, string> = { fastest: "Fastest", "less-effort": "Less effort", "fewer-boardings": "Fewer boardings" };
function initialAcquisitionSupported(mode: ModelMode, options: Options, waypoints: Place[]) {
  return mode === "baseline" && !options.arriveBy && !waypoints.length && !hillSearch(options)
    && requestedObjectives(options).length > 0 && requestedObjectives(options).every(objective => objective in INITIAL_CATEGORIES);
}
function initialRecommendationsReady(session: SearchSession) {
  if (session.evidencePending || session.routingEvidencePending || session.baseline.limited
    || session.confirmed?.baseline.limited || session.allTransit?.baseline.limited) return false;
  const proposals = recommend(session.confirmed?.baseline.journeys ?? [], session.baseline.journeys,
    session.allTransit?.baseline.journeys ?? [], session.options).proposals;
  const confirmed = (journey: Journey) => journey.transitLegs.every(leg => leg.mode !== "transit"
    || leg.bicycleOnBoard === false || session.options.takeBikeOnTransit === false || bicyclePermission(leg, session.options.fareProfile) === "confirmed");
  // Unknown/prohibited comparison winners are not a sufficient stopping point.
  // Use the actual displayed objective selection, not merely a retained label.
  return proposals.length > 0 && proposals.every(proposal => confirmed(proposal.journey))
    && proposals.some(proposal => metrics(proposal.journey).bike > 0 && proposal.journey.transitLegs.some(leg => leg.mode === "transit"))
    && requestedObjectives(session.options).every(objective => proposals.some(proposal => proposal.wins
      .some(win => win.categories.includes(INITIAL_CATEGORIES[objective]))));
}
function acquisitionContextKey(value: unknown): string {
  return JSON.stringify(value, (_key, item) => item && typeof item === "object" && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item);
}
function canRetainInitialAcquisition(previous: SearchSession | undefined, depth: "initial" | "full", mode: ModelMode,
  origin: Place, destination: Place, start: Date, options: Options, waypoints: Place[]): previous is SearchSession {
  return !!previous?.moreAlternativesAvailable && depth === "full" && mode === "baseline" && !previous.extended
    && !waypoints.length && !previous.waypoints?.length && +previous.start === +start
    && acquisitionContextKey(previous.origin) === acquisitionContextKey(origin)
    && acquisitionContextKey(previous.destination) === acquisitionContextKey(destination)
    && acquisitionContextKey(previous.options) === acquisitionContextKey(options);
}

async function planInternal(from: string | Place, to: string | Place, mode: ModelMode, options: Options,
  signal: AbortSignal, progress: Progress, publish: SearchUpdate = () => {},
  dependencies: { stationTransferFetcher?: typeof fetch; fetcher?: typeof fetch; start?: Date; arriveBy?: Date; gapMs?: number; waypoints?: (string | Place)[];
    officialStopClient?: OfficialStopClient | null; cyclingClient?: CyclingClient | null; cyclingFetcher?: typeof fetch; walkingClient?: WalkingClient; walkingFetcher?: typeof fetch; ojpClient?: OjpClient | null; nationalClient?: NationalTimetableClient | null; publicTimetable?: boolean;
    previous?: SearchSession; reuseRouting?: boolean; acquisitionDepth?: "initial" | "full"; timingClock?: () => number; onTiming?: (report: SearchTimingReport) => void } = {}): Promise<SearchSession> {
  const acquisitionDepth = dependencies.acquisitionDepth ?? "full";
  if (acquisitionDepth !== "initial" && acquisitionDepth !== "full") throw new Error("Choose initial or full route acquisition.");
  if (dependencies.arriveBy) options = { ...options, arriveBy: dependencies.arriveBy.toISOString() };
  validateOptions(options);
  // Persist the default explicitly in new requests, distinguishing them from
  // old snapshots whose off-transit options inferred a different bicycle.
  options = { ...options, bicycleAtOrigin: hasOriginBicycle(options) };
  validateRequiredStops((dependencies.waypoints ?? []).filter(point => typeof point === "string" || !isBicyclePickup(point)), MAX_WAYPOINTS);
  const now = Date.now(), deadline = options.arriveBy ? Date.parse(options.arriveBy) : undefined;
  // Historical searches remain possible. Future searches cannot require leaving
  // before now. An injected start is the earliest allowed origin departure.
  const start = dependencies.start ?? new Date(deadline === undefined ? now
    : Math.max(deadline - options.horizonMinutes * 60_000, deadline >= now ? now : -Infinity));
  progress("Finding both places…");
  const resolve = (value: string | Place) => typeof value === "string" ? geocode(value, signal, dependencies.fetcher) : value;
  const [origin, destination, ...resolvedWaypoints] = await measureStage(signal, "places", () => Promise.all([resolve(from), resolve(to), ...(dependencies.waypoints ?? []).filter(point => typeof point === "string" || !isBicyclePickup(point)).map(resolve)]));
  const waypoints = planningWaypoints(resolvedWaypoints, options);
  bicyclePossessionAtStages([origin, ...waypoints, destination], options);
  signal.throwIfAborted();
  const retainInitial = canRetainInitialAcquisition(dependencies.previous, acquisitionDepth, mode, origin, destination, start, options, waypoints);
  const client = dependencies.previous?.client.fork(signal) ?? new TimetableClient(signal, dependencies.gapMs ?? 400, dependencies.fetcher);
  // Only an explicit wider search for the identical request retains dated
  // evidence. Fresh provider responses still merge new bans into this graph.
  const network = retainInitial ? structuredClone(dependencies.previous!.network) : emptyNetwork();
  if (!dependencies.previous && (!dependencies.fetcher || dependencies.stationTransferFetcher)) client.stationTransfers = new StationTransferClient(dependencies.stationTransferFetcher);
  if (dependencies.officialStopClient !== undefined) client.officialStops = dependencies.officialStopClient?.fork(signal);
  else if (!dependencies.previous && !dependencies.fetcher) client.officialStops = new OfficialStopClient(signal);
  client.stopDateWindow = { from: swissDateTimeInput(start).slice(0, 10),
    through: swissDateTimeInput(new Date(Math.max(+start, deadline ?? +start + options.horizonMinutes * 60_000))).slice(0, 10) };
  client.publicTimetable = dependencies.previous?.client.publicTimetable ?? dependencies.publicTimetable ?? !dependencies.fetcher;
  const cyclingClient = options.walkingOnly || dependencies.cyclingClient === null || dependencies.previous && !dependencies.previous.cyclingClient ? undefined
    : dependencies.previous?.cyclingClient?.fork(signal, retainInitial) ?? dependencies.cyclingClient ?? new CyclingClient(signal, dependencies.cyclingFetcher, dependencies.gapMs, !dependencies.cyclingFetcher, undefined, options.cyclingPace, options.cyclingRoutePreference, undefined, options.hills, wantsObjective(options, "less-traffic"), options.hills?.mode === "gentler", options.followSignedRoutes, options.rainMode, Math.min(walkingLimit(options), options.horizonMinutes));
  if (cyclingClient) {
    network.cycling = cyclingClient.routes;
    network.cyclingVariants = cyclingClient.candidateRoutes;
    network.acquisitionCycling = cyclingClient.acquisitionCandidates;
  }
  const walkingClient = hasOriginBicycle(options) && !options.cyclingFinished && !hasBicycleStopActions(waypoints) && options.takeBikeOnTransit !== false && (options.cyclingPosition ?? "anywhere") === "anywhere" ? undefined
    : dependencies.previous?.walkingClient?.fork(signal) ?? dependencies.walkingClient
      ?? new WalkingClient(signal, dependencies.walkingFetcher ?? dependencies.cyclingFetcher ?? dependencies.fetcher);
  if (walkingClient) network.walking = walkingClient.routes;
  const comparisonEnabled = dependencies.cyclingClient !== null && (dependencies.previous
    ? dependencies.previous.comparisonEnabled ?? !!(dependencies.previous.cyclingClient || dependencies.previous.comparisonClient)
    : true);
  const session: SearchSession = { origin, destination, start, options: { ...options }, network, client, acquisitionDepth,
    originStations: [], destinationStations: [], baseline: timedSolve(signal, () => solve(network, origin, destination, start, options, "baseline")), extended: null, waypoints,
    reuseRouting: dependencies.reuseRouting ?? dependencies.previous?.reuseRouting,
    cyclingClient, walkingClient, comparisonEnabled, comparisonClient: dependencies.previous?.comparisonClient?.fork(signal),
    cyclingStatus: comparisonEnabled ? "loading" : undefined,
    cyclingCandidatePools: dependencies.previous?.cyclingCandidatePools ? new Map(dependencies.previous.cyclingCandidatePools) : undefined };
  // Show the cycling-only reference as soon as the places resolve, including
  // while stop/timetable requests are pending or ultimately fail.
  if (retainInitial) await refresh(session, false, publish);
  else publish({ ...session });
  if (dependencies.previous?.cyclingComparison && hasOriginBicycle(options) && !options.cyclingFinished && !hasBicycleStopActions(waypoints)) {
    session.cyclingComparison = timeCyclingComparison(session, dependencies.previous.cyclingComparison);
    session.cyclingStatus = "ready";
  } else startCyclingComparison(session, publish, dependencies.cyclingFetcher, dependencies.gapMs, comparisonEnabled);
  if (options.maxBoardings === 0) {
    // The last boarding may already be consumed. Resolve checked street stages
    // and explicit actions without resetting any budget or acquiring transit.
    await session.cyclingTask;
    signal.throwIfAborted();
    session.extendedComplete = true;
    await refresh(session, false, publish);
    return { ...session };
  }
  // Cycling can publish while independent transit-provider setup is pending.
  // Keep the same overall deadline and request limits.
  if (!dependencies.previous) await Promise.all([
    (async () => { client.ojp = dependencies.ojpClient !== undefined ? dependencies.ojpClient
      : dependencies.fetcher ? null : await measureStage(signal, "setup", () => OjpClient.connect(signal)); })(),
    (async () => { client.national = dependencies.nationalClient !== undefined ? dependencies.nationalClient
      : dependencies.fetcher ? null : await measureStage(signal, "setup", () => NationalTimetableClient.connect(signal)); })(),
  ]);
  if (client.ojp) client.ojp.signal = signal;
  if (waypoints.length) return planWaypointStages(session, mode, progress, publish);
  // Stop discovery at one end can run while the other end's road/terrain
  // check is pending. Both clients retain their own serialized rate limits.
  await Promise.all([
    roadCandidates(session, origin, endpointTravelLimit(options, "access"), "access", progress)
      .then(stops => { session.originStations = stops; publish({ ...session }); }),
    roadCandidates(session, destination, endpointTravelLimit(options, "egress"), "egress", progress)
      .then(stops => { session.destinationStations = stops; publish({ ...session }); }),
  ]);
  if (!session.originStations.length || !session.destinationStations.length) {
    await session.cyclingTask;
    signal.throwIfAborted();
    if (!walkingJourney(network, [origin, destination], start, options)
      && (!session.cyclingComparison || (options.cyclingPosition ?? "anywhere") !== "anywhere")) throw new Error(stationAccessError(session));
    client.warnings.add(stationAccessError(session));
    await refresh(session, mode === "extended", publish);
    return { ...session };
  }
  client.beginPhase();
  const queried = new Set<string>();
  let railExitsChecked = false, normalPairs = 0;
  const queryPairs = async (limit = SEARCH_LIMITS.baselinePairs) => {
    for (const s of [...session.originStations, ...session.destinationStations]) network.stops.set(s.id, s);
    const pairs = selectStationPairs(session.originStations, session.destinationStations, options.maxBikeMinutes, queried, limit, hillSearch(options));
    for (const [a, b] of pairs) {
      if (queried.has(`${a.id}:${b.id}`)) continue;
      progress(session.baseline.journeys.length ? "Your first options are ready. Checking a few alternatives…" : `Finding connections from ${a.name} to ${b.name}…`);
      queried.add(`${a.id}:${b.id}`);
      normalPairs++;
      const queryTime = deadline === undefined ? +start + (endpointMinutes(a) + options.boardingMinutes) * 60_000 : deadline - endpointMinutes(b) * 60_000;
      await connections(network, client, a, b, new Date(queryTime), options.boardingMinutes, !!options.arriveBy);
      signal.throwIfAborted();
      await refresh(session, mode === "extended", publish);
      startBicycleEvidence(session, mode === "extended", publish);
      // If no transit route is ready, refine the returned endpoints before
      // optional rail exits. Once a route is ready, retain the rail priority
      // used to find useful journeys with fewer boardings.
      const readyTransit = [...session.baseline.journeys, ...session.extended?.journeys ?? []]
        .filter(j => j.transitLegs.some(l => l.mode === "transit"));
      if (!readyTransit.length)
        await refreshRoads(session, mode === "extended", publish, progress, 1);
      // An already observed short finish needs no extra timetable request. Give
      // it one of this pass's existing four destination slots only when the
      // selected origin already boards without an access check. After paid
      // origin access, or the readiness pass above, retain the rail-exit priority
      // so another bus finish cannot exhaust the remaining cycling budget.
      const exactOriginReady = !!origin.stopId && readyTransit.some(j => j.originStation.id === origin.stopId
        && endpointMinutes(j.originStation) === 0);
      const earlyDestinationChecks = exactOriginReady && !railExitsChecked && mode !== "extended" && !session.waypoints?.length
        ? await prepareObservedCycling(session, progress, () => cyclingUpdate(session, false, publish), 1, { destinationOnly: true }) : 0;
      if (!railExitsChecked && mode !== "extended") {
        railExitsChecked = true;
        const exits = railExitCandidates(session).filter(s => !queried.has(`${a.id}:${s.id}`)).slice(0, SEARCH_LIMITS.railExitQueries);
        for (const exit of exits) {
          progress(`Checking trains to ${exit.name} for a cycling finish…`);
          queried.add(`${a.id}:${exit.id}`);
          const walkingEgress = endpointIsWalking(options, "egress");
          const updateFinish = () => cyclingUpdate(session, false, publish);
          if (deadline !== undefined) {
            if (walkingEgress) await session.walkingClient?.route(exit, destination);
            else if (cyclingClient) await cyclingWithReadyRefresh(cyclingClient, exit, destination, updateFinish);
          }
          const finish = atEndpoint(exit, destination, network, "egress", options);
          if (deadline !== undefined && !endpointFits(finish, options, "egress")) continue;
          await connections(network, client, a, exit, new Date(deadline === undefined
            ? +start + (endpointMinutes(a) + options.boardingMinutes) * 60_000 : deadline - endpointMinutes(finish) * 60_000), options.boardingMinutes, !!options.arriveBy);
          if (cyclingClient) {
            progress(`Checking the cycling finish from ${exit.name}…`);
            const checkedExit = network.stops.get(exit.id) ?? exit;
            if (walkingEgress) await session.walkingClient?.route(checkedExit, destination);
            else await cyclingWithReadyRefresh(cyclingClient, checkedExit, destination, updateFinish, terminalCyclingPolicy(session, checkedExit));
          }
          await refresh(session, false, publish);
        }
      }
      if (acquisitionDepth === "initial" && normalPairs === 1 && initialAcquisitionSupported(mode, options, waypoints)) {
        // Initial coverage includes the observed short finish and both existing
        // rail probes. Wider endpoint/neighbor exploration is a separate action,
        // not a dominance claim about the alternatives still unqueried.
        await session.evidenceTask;
        await refresh(session, false, publish);
        if (initialRecommendationsReady(session)) {
          await session.cyclingTask;
          await settleCyclingEvidence(session, false, publish);
          await refresh(session, false, publish);
          if (initialRecommendationsReady(session)) {
            session.moreAlternativesAvailable = true;
            return;
          }
        }
      }
      await refreshRoads(session, mode === "extended", publish, progress, 4, earlyDestinationChecks);
    }
  };
  // Give Extended its transfer-discovery work before ordinary alternative
  // pairs and rail exits spend the entire shared request/deadline allowance.
  await queryPairs(mode === "extended" || hillSearch(options) ? 1 : SEARCH_LIMITS.baselinePairs);
  if (session.moreAlternativesAvailable) return { ...session };
  if (hillSearch(options) && cyclingClient) {
    progress("Comparing station access and exits for less cycling ascent…");
    session.originStations = await roadCandidates(session, origin, endpointTravelLimit(options, "access"), "access", progress, true, true);
    session.destinationStations = await roadCandidates(session, destination, endpointTravelLimit(options, "egress"), "egress", progress, true, true);
    await queryPairs(Math.min(2, SEARCH_LIMITS.baselinePairs - normalPairs));
  }
  if (mode === "extended") return extendInternal(session, progress, publish);
  if (cyclingClient && normalPairs < SEARCH_LIMITS.baselinePairs) {
    // The hill search already expanded these pools. Reuse their checked roads.
    session.originStations = await roadCandidates(session, origin, endpointTravelLimit(options, "access"), "access", progress, false, true);
    session.destinationStations = await roadCandidates(session, destination, endpointTravelLimit(options, "egress"), "egress", progress, false, true);
    await queryPairs(SEARCH_LIMITS.baselinePairs - normalPairs);
  }
  await session.cyclingTask;
  const mixed = [...session.baseline.journeys, ...session.extended?.journeys ?? []];
  const slowerThanCycling = (options.cyclingPosition ?? "anywhere") === "anywhere" && session.cyclingComparison && cyclingDurationFits(session.cyclingComparison.minutes - (session.cyclingComparison.stops ?? []).reduce((n, s) => n + s.visit.minutes, 0), options) && mixed.every(j => j.totalMinutes > session.cyclingComparison!.minutes);
  if ((!mixed.length || slowerThanCycling) && !client.failures) {
    // Finding an overnight wait is not enough to stop looking for useful local PT.
    session.originStations = await roadCandidates(session, origin, endpointTravelLimit(options, "access"), "access", progress, true);
    session.destinationStations = await roadCandidates(session, destination, endpointTravelLimit(options, "egress"), "egress", progress, true);
    await queryPairs();
  }
  await session.cyclingTask;
  await refresh(session, false, publish);
  return { ...session };
}

async function seedDepartures(session: SearchSession, station: Stop, ready: Date) {
  const dt = swissDateParts(ready);
  const data = await measureStage(session.client.signal, "timetable", () => session.client.get<{ stationboard?: BoardJourney[] }>("stationboard", new URLSearchParams({
    id: station.id, datetime: `${dt.date} ${dt.time}`, limit: "6",
  })));
  session.client.rejectedSections += addStationboard(session.network, data?.stationboard ?? []);
  if (session.client.stationTransfers) await measureStage(session.client.signal, "transfers", () => session.client.stationTransfers!.hydrate(session.network, session.client.signal));
}

async function extendInternal(session: SearchSession, progress: Progress, publish: SearchUpdate = () => {}): Promise<SearchSession> {
  if (session.extendedComplete) return session;
  if (session.waypoints?.length && !session.waypointStations)
    return planWaypointStages(session, "extended", progress, publish);
  await refresh(session, true, publish);
  const { network, client, options: o, origin, destination, start } = session;
  const transferLimit = cyclingTransferLimit(o, "extended");
  client.beginPhase();
  session.cyclingClient?.beginPhase();
  if (transferLimit > 0 && o.maxIntermediateMinutes > 0) {
    // Seed real services even when no complete Baseline connection exists.
    for (const station of session.originStations.slice(0, SEARCH_LIMITS.stationboards)) {
      if ([...network.edges.values()].some(e => e.from === station.id && e.leg.mode === "transit"
        && journeyLegAllowed(e.leg, o) && e.leg.departure && +e.leg.departure >= +start)) continue;
      progress(`Exploring services from ${station.name}…`);
      await seedDepartures(session, station, new Date(+start + (endpointMinutes(station) + o.boardingMinutes) * 60_000));
      await refreshRoads(session, true, publish, progress);
    }
    const points = [origin, ...session.waypoints ?? [], destination];
    // Each round starts from states that have used exactly that many transfers.
    // Counts, request quotas, cycling budgets and the search deadline never reset.
    for (let round = 0; round < transferLimit; round++) {
      const analyses = await analyzeRouting(session, points, { ...o, maxCyclingTransfers: round }, "extended");
      const exits = analyses.flatMap(solution => session.waypoints?.length ? (solution as WaypointSolution).transferExits
        : solution.reachable.filter(l => !l.needsTransit).map(l => ({ ...l, stage: 0 }))).filter(l => l.middle === round && l.boardings > 0 && l.boardings < o.maxBoardings
        && !samePlace(network.stops.get(l.stop)!, points[l.stage + 1]))
        .sort((a, b) => haversineKm(network.stops.get(a.stop)!, points[a.stage + 1])
          - haversineKm(network.stops.get(b.stop)!, points[b.stage + 1]) || a.time - b.time || a.bike - b.bike);
      const groups = [...new Map(exits.map(l => [`${l.stage}|${l.stop}`, l])).values()].slice(0, SEARCH_LIMITS.transferStops);
      let queries = 0;
      for (const exit of groups) {
        const from = network.stops.get(exit.stop)!, goal = points[exit.stage + 1];
        progress(`Checking cycling connection ${round + 1} of ${transferLimit} near ${from.name}…`);
        const candidates = [...await nearby(from, client), ...network.stops.values(), ...MAJOR_STATIONS.map(s => ({ ...s, kind: "train" }))];
        const neighbors = [...new Map(candidates.map(s => [s.id, s])).values()]
          .filter(s => s.id !== from.id && !samePlace(s, goal) && haversineKm(from, s) > .001 && (session.cyclingClient
            ? cyclingLowerBound(haversineKm(from, s), o) : cyclingMinutes(haversineKm(from, s), o.cyclingPace)) <= o.maxIntermediateMinutes)
          .sort((a, b) => haversineKm(a, goal) - haversineKm(b, goal) || a.id.localeCompare(b.id))
          .slice(0, SEARCH_LIMITS.neighborsPerTransfer);
        for (const neighbor of neighbors) {
          if (session.cyclingClient) await session.cyclingClient.route(from, neighbor);
          const links = cyclingChoices(acquisitionNetwork(network), from, neighbor, o.cyclingPace)
            .filter(link => link.minutes > 0 && cyclingFits(link.route, o.maxIntermediateMinutes, walkingLimit(o), link.minutes));
          const combinations = exits.filter(label => label.stop === from.id && label.stage === exit.stage)
            .flatMap(label => links.filter(link => label.bike + cyclingEffort(link.route, link.minutes).bike <= o.maxBikeMinutes)
              .map(link => ({ label, link, ready: label.time + (link.minutes + o.boardingMinutes) * 60_000 })))
            .sort((a, b) => a.ready - b.ready);
          if (!combinations.length) continue;
          const feasible = combinations.map(choice => choice.label);
          network.stops.set(neighbor.id, neighbor);
          const ready = new Date(combinations[0].ready);
          const ends = session.waypointStations?.[exit.stage + 1] ?? session.destinationStations;
          for (const end of ends.slice(0, 1)) {
            if (queries >= SEARCH_LIMITS.suffixQueries) break;
            queries++;
            const bounds = o.arriveBy ? await waypointArrivalBounds(session, exit.stage + 1, "extended") : [+ready];
            for (const bound of bounds.slice(0, 1)) {
              const egress = endpointMinutes(atEndpoint(end, goal, network, "egress", o));
              if (o.arriveBy && !Number.isFinite(egress)) continue;
              await connections(network, client, neighbor, end, new Date(bound - (o.arriveBy ? egress * 60_000 : 0)), o.boardingMinutes, !!o.arriveBy);
            }
          }
          // A second cycling transfer can be essential: the first onward query
          // may return nothing. Seed the next ride instead of stopping there.
          if (round + 1 < transferLimit && feasible.some(l => l.boardings + 2 <= o.maxBoardings))
            await seedDepartures(session, neighbor, ready);
          await refreshRoads(session, true, publish, progress);
        }
      }
      if (session.waypoints?.length) await queryWaypointStages(session, "extended", progress, publish);
    }
  }
  client.signal.throwIfAborted();
  progress("Selecting useful trade-offs in both models…");
  session.extendedComplete = true;
  await session.cyclingTask;
  await refresh(session, true, publish);
  return { ...session };
}

async function planWaypointStages(session: SearchSession, mode: ModelMode, progress: Progress, publish: SearchUpdate): Promise<SearchSession> {
  const { origin, destination, waypoints = [], network, client, options, start } = session;
  const points = [origin, ...waypoints, destination], candidates: Station[][] = [];
  const possession = bicyclePossessionAtStages(points, options);
  for (let index = 0; index < points.length; index++) {
    const stops: Station[] = [];
    // Arrive before a stop action, depart after it. A pickup needs walking
    // access and cycling egress; leaving a bike needs the opposite.
    for (const direction of ["egress", "access"] as const) {
      if (index === 0 && direction === "egress" || index === points.length - 1 && direction === "access") continue;
      const withBicycle = possession[direction === "access" ? index : index - 1];
      const scoped = possessionOptions(options, withBicycle);
      const limit = endpointTravelLimit(scoped, direction);
      stops.push(...await roadCandidates(session, points[index], limit, direction, progress, false, false, scoped));
      // Riding placement can leave a walking approach while the bicycle stays
      // with the traveller. Keep that physical path available at middle stops.
      if (withBicycle && index > 0 && index < points.length - 1 && options.cyclingPosition !== "anywhere")
        stops.push(...await roadCandidates(session, points[index], walkingLimit(options),
          direction, progress, false, false, possessionOptions(options, false)));
    }
    client.signal.throwIfAborted();
    const unique = [...new Map(stops.map(stop => [stop.id, stop])).values()];
    candidates.push(unique);
    for (const stop of unique) network.stops.set(stop.id, stop);
    if (index === 0) session.originStations = unique;
    if (index === points.length - 1) session.destinationStations = unique;
    await refresh(session, mode === "extended", publish);
  }
  session.waypointStations = candidates;
  if (session.walkingClient) for (let i = 1; i < points.length; i++) {
    if (haversineKm(points[i - 1], points[i]) / WALKING_SPEED_KMH * 60 <= walkingLimit(options))
      await session.walkingClient.route(points[i - 1], points[i]);
  }
  await session.cyclingTask;
  client.beginPhase();
  await queryWaypointStages(session, mode, progress, publish);
  if (mode === "extended") return extendInternal(session, progress, publish);
  await refresh(session, false, publish);
  return { ...session };
}

async function queryWaypointStages(session: SearchSession, mode: ModelMode, progress: Progress, publish: SearchUpdate) {
  const { origin, destination, network, client, options, start } = session;
  const points = [origin, ...session.waypoints ?? [], destination], candidates = session.waypointStations!;
  const possession = bicyclePossessionAtStages(points, options);
  // Each stage starts from a reachable shared-frontier time. Its possession is
  // fixed until the next explicitly requested stop action.
  const stages = Array.from({ length: points.length - 1 }, (_, i) => i);
  if (options.arriveBy) stages.reverse();
  for (const stage of stages) {
    const withBicycle = possession[stage];
    if (withBicycle && options.takeBikeOnTransit === false) continue;
    const accessModes: ("bike" | "walk")[] = !withBicycle || options.walkingOnly || options.cyclingFinished || options.cyclingPosition === "end-only"
      ? ["walk"] : options.cyclingPosition === "start-only" && stage > 0 ? ["bike", "walk"] : ["bike"];
    for (const accessMode of accessModes) {
      const accessOptions: Options = { ...possessionOptions(options, withBicycle), walkingOnly: accessMode === "walk",
        cyclingPosition: accessMode === "walk" ? "end-only" : "anywhere" };
      const from = (candidates[stage] ?? []).map(s => atEndpoint(s, points[stage], network, "access", accessOptions)).filter(s => endpointFits(s, accessOptions, "access"));
      const egressOptions = possessionOptions(options, withBicycle);
      const to = (candidates[stage + 1] ?? []).map(s => atEndpoint(s, points[stage + 1], network, "egress", egressOptions)).filter(s => endpointFits(s, egressOptions, "egress"));
      const pairs = selectStationPairs(from, to, options.maxBikeMinutes, new Set(), 2, hillSearch(options));
      for (const [a, b] of pairs) {
        // Preserve independently reachable stage times. An earlier prohibited ride
        // must neither block the comparison nor replace later bicycle-aware queries.
        const arrivals = options.arriveBy ? await waypointArrivalBounds(session, stage + 1, mode)
          : [...new Set((await analyzeRouting(session, points, options, mode, true))
            .map(solution => (solution as WaypointSolution).stageArrivalsByMode[stage][accessMode]).filter(Number.isFinite))];
        for (const reachable of arrivals) {
          progress(`Checking stage ${stage + 1} of ${points.length - 1}: ${points[stage].label} → ${points[stage + 1].label}…`);
          await connections(network, client, a, b, new Date(reachable + (options.arriveBy
            ? -endpointMinutes(b) : endpointMinutes(a) + options.boardingMinutes) * 60_000), options.boardingMinutes, !!options.arriveBy);
          client.signal.throwIfAborted();
          await refreshRoads(session, mode === "extended", publish, progress);
        }
      }
    }
  }
}

// Acquire suffixes first for arrive-by, then connect preceding stages to their
// actual departure times. The final forward search rechecks all shared budgets,
// permissions and transfer rules across the whole ordered journey.
async function waypointArrivalBounds(session: SearchSession, next: number, mode: ModelMode): Promise<number[]> {
  const { network, options: originalOptions, start } = session;
  const fullPoints = [session.origin, ...session.waypoints ?? [], session.destination];
  const possession = bicyclePossessionAtStages(fullPoints, originalOptions);
  const points = fullPoints.slice(next).map(point => ({ ...point }));
  const deadline = Date.parse(originalOptions.arriveBy!);
  if (points.length === 1) return [deadline];
  // The suffix begins AFTER this stop's action. Do not collect/leave twice.
  const options = { ...originalOptions, bicycleAtOrigin: possession[next], bicyclePickup: undefined,
    bicycleCollectedAt: undefined, walkingOnly: originalOptions.walkingOnly };
  points[0] = { ...points[0], bicycleAction: undefined, bicyclePickup: undefined, visit: undefined };
  // A suffix need not supply cycling already available in earlier stages.
  // The final whole-journey search enforces the requested minimum.
  const analyses = await analyzeRouting(session, points, { ...options, minBikeMinutes: 0 }, mode, true);
  const bounds = analyses.flatMap(({ journeys }) => journeys.length
    ? [Math.max(...journeys.map(j => +j.startTime)) - (fullPoints[next].visit?.minutes ?? 0) * 60000] : []);
  const visits = fullPoints.slice(next, -1).reduce((sum, p) => sum + (p.visit?.minutes ?? 0), 0);
  // A direct mixed suffix may walk to collection, ride to a leave stop, then
  // walk again. Preserve time/riding trade-offs under the shared upper bound.
  let direct = [{ minutes: 0, bike: 0 }];
  const acquisition = acquisitionNetwork(network);
  for (let i = 1; i < points.length && direct.length; i++) {
    const withBicycle = possession[next + i - 1];
    const links = withBicycle && !options.cyclingFinished && options.cyclingPosition !== "start-only"
      ? cyclingChoices(acquisition, points[i - 1], points[i], options.cyclingPace)
        .filter(link => !link.route?.blocked && cyclingFits(link.route,
          Math.max(options.maxAccessMinutes, options.maxEgressMinutes), walkingLimit(options), link.minutes))
        .map(link => ({ minutes: link.minutes, bike: cyclingEffort(link.route, link.minutes).bike })) : [];
    if (!withBicycle || options.cyclingFinished || options.cyclingPosition !== "anywhere") {
      const walk = cachedWalking(network.walking, points[i - 1], points[i]);
      if (walk && walk.minutes <= walkingLimit(options)) links.push({ minutes: walk.minutes, bike: 0 });
    }
    const combined = direct.flatMap(prefix => links.map(link => ({ minutes: prefix.minutes + link.minutes, bike: prefix.bike + link.bike })))
      .filter(total => total.bike <= options.maxBikeMinutes).sort((a, b) => a.minutes - b.minutes || a.bike - b.bike);
    let leastRiding = Infinity;
    direct = combined.filter(total => { if (total.bike >= leastRiding) return false; leastRiding = total.bike; return true; });
  }
  if (direct.length && deadline - (direct[0].minutes + visits) * 60_000 >= +start)
    bounds.push(deadline - (direct[0].minutes + visits) * 60_000);
  return [...new Set(bounds.filter(Number.isFinite))];
}

export type PlanDependencies = NonNullable<Parameters<typeof planInternal>[7]> & { deadlineMs?: number };
function recordReady(timing: SearchTiming, session: SearchSession, mode: ModelMode) {
  const journeys = (mode === "extended" ? session.extended ?? session.baseline : session.baseline).journeys;
  const transit = journeys.some(j => j.transitLegs.some(l => l.mode === "transit"));
  const comparison = session.cyclingComparison;
  const cycling = !!comparison && !comparison.outsideTimeWindow && (session.options.cyclingPosition ?? "anywhere") === "anywhere"
    && cyclingDurationFits(comparison.minutes - (comparison.stops ?? []).reduce((n, s) => n + s.visit.minutes, 0), session.options);
  const confirmed = (mode === "extended" ? session.confirmed?.extended ?? session.confirmed?.baseline : session.confirmed?.baseline)?.journeys
    .some(journey => journey.transitLegs.some(leg => leg.mode === "transit")) ?? false;
  const selected = (group?: { baseline: Solution; extended: Solution | null }) =>
    (mode === "extended" ? group?.extended ?? group?.baseline : group?.baseline)?.journeys ?? [];
  const mixed = recommend(selected(session.confirmed), journeys, selected(session.allTransit), session.options).proposals
    .map(proposal => proposal.journey).filter(journey => metrics(journey).bike > 0
      && journey.transitLegs.some(leg => leg.mode === "transit"));
  const confirmedMixed = mixed.some(journey => journey.transitLegs.every(leg => leg.mode !== "transit"
    || leg.bicycleOnBoard === false || session.options.takeBikeOnTransit === false || bicyclePermission(leg, session.options.fareProfile) === "confirmed"));
  timing.result(transit, cycling || journeys.length > 0, confirmed, mixed.length > 0, confirmedMixed);
}
function timingStatus(session: SearchSession) {
  return session.searchIncomplete || session.routingEvidencePending || [session, session.confirmed, session.allTransit].some(s => s?.baseline.limited || s?.extended?.limited)
    ? "limited" as const : "complete" as const;
}
export async function plan(from: string | Place, to: string | Place, mode: ModelMode, options: Options,
  signal: AbortSignal, progress: Progress, publish: SearchUpdate = () => {}, dependencies: PlanDependencies = {}): Promise<SearchSession> {
  const deadline = new SearchDeadline(signal, dependencies.deadlineMs ?? (options.cyclingRoutePreference ? TERRAIN_SEARCH_DEADLINE_MS : SEARCH_DEADLINE_MS));
  const timing = new SearchTiming(dependencies.timingClock);
  bindSearchTiming(deadline.signal, timing);
  dependencies.onTiming?.(timing.report());
  let latest: SearchSession | undefined;
  const update: SearchUpdate = session => { if (!deadline.signal.aborted) {
    recordReady(timing, session, mode); session.timing = timing.report();
    session.requestSignal = signal; latest = session; dependencies.onTiming?.(session.timing); publish(session);
  } };
  const report: Progress = message => { if (!deadline.signal.aborted) progress(message); };
  try {
    const result = await deadline.run(async () => {
      const result = await planInternal(from, to, mode, options, deadline.signal, report, update, dependencies);
      await settleCyclingEvidence(result, mode === "extended", update);
      deadline.signal.throwIfAborted();
      result.evidencePending = false;
      await refresh(result, mode === "extended", update);
      return result;
    });
    recordReady(timing, result, mode);
    const measured = timing.finish(timingStatus(result)); dependencies.onTiming?.(measured);
    return { ...result, timing: measured, requestSignal: signal, searchElapsedMs: Date.now() - deadline.started };
  } catch (error) {
    if (!deadline.expired) { dependencies.onTiming?.(timing.finish(signal.aborted ? "cancelled" : "failed")); throw error; }
    if (!latest) { dependencies.onTiming?.(timing.finish("limited")); throw new Error("The search time limit was reached before the places could be checked. Please try again."); }
    latest.client.warnings.add("Search time limit reached. Completed routes are kept; some alternatives could not be checked.");
    latest.evidencePending = false; latest.searchIncomplete = true; latest.searchElapsedMs = Date.now() - deadline.started;
    // Acquisition can update evidence before reaching a refresh (for example
    // while station transfers are pending). Never retain now-invalid candidates.
    refreshPublishedRoutingEvidence(latest);
    // The Worker is terminated; keep only the conservative completed candidates.
    recordReady(timing, latest, mode); latest.timing = timing.finish("limited"); dependencies.onTiming?.(latest.timing);
    publish({ ...latest });
    return { ...latest };
  }
}

export async function extend(session: SearchSession, progress: Progress, publish: SearchUpdate = () => {}, signal?: AbortSignal,
  onTiming?: (report: SearchTimingReport) => void): Promise<SearchSession> {
  if (session.extendedComplete) return session;
  if (session.cyclingCandidatePools && (!session.originStations.length || !session.destinationStations.length))
    return plan(session.origin, session.destination, "extended", session.options,
      signal ?? session.requestSignal ?? session.client.signal, progress, publish,
      { start: session.start, waypoints: session.waypoints, previous: session, onTiming });
  const deadline = new SearchDeadline(signal ?? session.requestSignal ?? session.client.signal,
    session.options.cyclingRoutePreference ? TERRAIN_SEARCH_DEADLINE_MS : SEARCH_DEADLINE_MS);
  const timing = new SearchTiming(); bindSearchTiming(deadline.signal, timing);
  onTiming?.(timing.report());
  // This is an explicit new action after Baseline; retain its results and
  // verified paths, but do not inherit an exhausted provider allowance.
  session = { ...session, evidencePending: false, evidenceTask: undefined,
    acquisitionDepth: "full", moreAlternativesAvailable: false,
    requestSignal: signal ?? session.requestSignal, client: session.client.fork(deadline.signal),
    cyclingClient: session.cyclingClient?.fork(deadline.signal),
    walkingClient: session.walkingClient?.fork(deadline.signal),
    network: { ...session.network, stops: new Map(session.network.stops), edges: new Map(session.network.edges) } };
  if (session.cyclingClient) session.network.cycling = session.cyclingClient.routes;
  if (session.walkingClient) session.network.walking = session.walkingClient.routes;
  session.client.signal = deadline.signal;
  if (session.client.ojp) session.client.ojp.signal = deadline.signal;
  if (session.client.national) session.client.national.signal = deadline.signal;
  if (session.cyclingClient) session.cyclingClient.signal = deadline.signal;
  if (session.comparisonClient) session.comparisonClient.signal = deadline.signal;
  const update: SearchUpdate = result => { if (!deadline.signal.aborted) {
    recordReady(timing, result, "extended"); result.timing = timing.report(); onTiming?.(result.timing); publish(result);
  } };
  try {
    const result = await deadline.run(async () => {
      const result = await extendInternal(session, message => { if (!deadline.signal.aborted) progress(message); }, update);
      await settleCyclingEvidence(result, true, update);
      deadline.signal.throwIfAborted();
      result.evidencePending = false;
      await refresh(result, true, update);
      return result;
    });
    recordReady(timing, result, "extended"); const measured = timing.finish(timingStatus(result)); onTiming?.(measured);
    return { ...result, timing: measured, searchElapsedMs: Date.now() - deadline.started };
  }
  catch (error) {
    if (!deadline.expired) { onTiming?.(timing.finish(deadline.signal.aborted ? "cancelled" : "failed")); throw error; }
    session.evidencePending = false; session.searchIncomplete = true;
    session.client.warnings.add("Search time limit reached. Completed routes are kept; some cycling transfers could not be checked.");
    refreshPublishedRoutingEvidence(session);
    // The Worker is terminated; keep only the conservative completed candidates.
    recordReady(timing, session, "extended"); session.timing = timing.finish("limited"); onTiming?.(session.timing);
    session.searchElapsedMs = Date.now() - deadline.started; publish({ ...session });
    return { ...session };
  }
}
