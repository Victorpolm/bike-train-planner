import { validTravelProfile } from "./travelProfile.ts";
import { bicyclePossessionAtStages, bicycleRoutingPoint, bicycleStopAction, hasBicycleStopActions, hasOriginBicycle, requiresBicyclePickup, validateBicyclePickup } from "./bicycleAvailability.ts";
import { ENDPOINT_MATCH_TOLERANCE_METRES } from "./endpointWalking.ts";
import type { FareProfile } from "./fares.ts";
import { journeyAllowance } from "./journeyAllowance.ts";
import { journeyClock, prefixOriginClock, type PrefixOriginClock } from "./journeyClock.ts";
import { arrivalTime, departureTime, moveAfter, realtimeUnavailable } from "./realtime.ts";
import { cyclingDurationFits, cyclingMinimumResource } from "./cyclingDuration.ts";
import { boardingCheck, transferContextKey } from "./transferTimes.ts";
import { addClimb, climbingTradeoff, climbVector, hillSearch, journeyClimb, routeClimb, validateHills, type Climb, type HillPreferences } from "./hills.ts";
import { validateCyclingPace, type CyclingPace } from "./cyclingPace.ts";
import { ROUTE_PREFERENCES, type RoutePreference } from "./cyclingPreferences.ts";
import { cyclingMinutes, haversineKm, type Journey, type Place, type Point, type Station, type TransitLeg } from "./routing.ts";
import { cyclingForEndpoints } from "./endpointAccess.ts";
import { cachedCycling, cyclingEffort, cyclingFits, cyclingKey, samePlace, type CyclingRoute } from "./cycling.ts";
import { type BusPreference } from "./busCarriage.ts";
import { BICYCLE_SCOPES, bicycleLegAllowed, type BicycleScope } from "./bicyclePermission.ts";
import { cachedWalking, DEFAULT_WALKING_MINUTES, walkingLeg, walkingLimit, type WalkingAllowance, type WalkingRoute } from "./walking.ts";
import { BOARDING_COMPROMISE, JOURNEY_OBJECTIVES, checkedJourneyPrice, farePathKey, journeyCyclingPolicy, hasCyclingRefinement, journeyEffort, journeyTraffic, trafficIntensity, objectiveResources, reservationMetrics, wantsObjective, type JourneyObjective, type ObjectiveFareContext } from "./journeyObjectives.ts";

export type ModelMode = "baseline" | "extended";
export type EndpointPreference = "none" | "start" | "end" | "both";
export type CyclingPosition = "anywhere" | "start-only" | "end-only";
export type Options = {
  fareProfile?: FareProfile;
  /** Continuation while the bicycle is stored elsewhere. */
  walkingOnly?: boolean;
  objectives?: readonly JourneyObjective[];
  /** Destination deadline, including the final cycling/walking sections. */
  arriveBy?: string;
  hills?: HillPreferences;
  climbOptimization?: boolean;
  cyclingPosition?: CyclingPosition;
  /** Replanning after the allowed riding phase has ended; possession is unchanged. */
  cyclingFinished?: boolean;
  takeBikeOnTransit?: boolean;
  /** Possession at the origin; omitted means the traveller starts with a bicycle. */
  bicycleAtOrigin?: boolean;
  /** Trip-specific preference for mapped surfaces less susceptible to mud. */
  rainMode?: boolean;
  /** Fixed location of the bicycle used after transit; never reassigned to a station. */
  bicyclePickup?: Place;
  /** Journey continuation after the user explicitly confirms bicycle collection. */
  bicycleCollectedAt?: Place;
  /** Numeric caps belong to legacy requests; new UI searches use unlimited. */
  maxWalkingMinutes?: WalkingAllowance;
  maxCyclingTransfers?: number;
  maxBikeMinutes: number;
  /** Shared across the whole journey, including ordered waypoint stages. */
  minBikeMinutes?: number;
  maxAccessMinutes: number;
  maxEgressMinutes: number;
  maxIntermediateMinutes: number;
  maxBoardings: number;
  horizonMinutes: number;
  boardingMinutes: number;
  /** Legacy saved-setting field; all current objectives use the shared 25% / 120-minute allowance. */
  extraTimeMinutes: number;
  endpointPreference: EndpointPreference;
  busPreference: BusPreference;
  bicycleScope?: BicycleScope;
  cyclingPace?: CyclingPace;
  cyclingRoutePreference?: RoutePreference;
  followSignedRoutes?: boolean;
};
export const DEFAULT_OPTIONS: Options = {
  cyclingPosition: "anywhere", takeBikeOnTransit: true, maxWalkingMinutes: DEFAULT_WALKING_MINUTES, maxCyclingTransfers: 2,
  maxBikeMinutes: 90, maxAccessMinutes: 60, maxEgressMinutes: 60,
  maxIntermediateMinutes: 20, maxBoardings: 4, horizonMinutes: 1440,
  boardingMinutes: 3, extraTimeMinutes: 60, endpointPreference: "none", busPreference: "include-unknown",
};
export function cyclingTransferLimit(o: Options, mode: ModelMode): number {
  return !o.walkingOnly && !o.cyclingFinished && o.takeBikeOnTransit !== false && mode === "extended" && (o.cyclingPosition ?? "anywhere") === "anywhere"
    ? Math.max(0, Math.min(o.maxCyclingTransfers ?? 2, o.maxBoardings - 1)) : 0;
}
export function endpointCyclingLimit(o: Options, direction: "access" | "egress"): number {
  if (o.cyclingFinished) return 0;
  if (!hasOriginBicycle(o) && (direction === "access" || !requiresBicyclePickup(o))) return 0;
  if (direction === "access" && o.cyclingPosition === "end-only" || direction === "egress" && o.cyclingPosition === "start-only") return 0;
  return Math.min(o.maxBikeMinutes, direction === "access" ? o.maxAccessMinutes : o.maxEgressMinutes);
}
export const endpointIsWalking = (o: Options, direction: "access" | "egress") =>
  !!o.walkingOnly || !!o.cyclingFinished || !hasOriginBicycle(o) && (direction === "access" || !requiresBicyclePickup(o))
  || direction === "access" && o.cyclingPosition === "end-only" || direction === "egress" && o.cyclingPosition === "start-only";
export const endpointMinutes = (station: Station) => station.bikeMinutes + (station.walkMinutes ?? 0);
export const endpointTravelLimit = (o: Options, direction: "access" | "egress") => endpointIsWalking(o, direction)
  ? walkingLimit(o) : endpointCyclingLimit(o, direction);
export const endpointFits = (station: Station, o: Options, direction: "access" | "egress") =>
  Number.isFinite(endpointMinutes(station)) && station.bikeMinutes <= endpointCyclingLimit(o, direction) + 1e-9
    && (station.walkMinutes ?? 0) <= walkingLimit(o) + 1e-9;
export const journeyLegAllowed = (leg: TransitLeg, o: Options, withBicycle = leg.bicycleOnBoard ?? hasOriginBicycle(o)) => {
  if (realtimeUnavailable(leg) || leg.mode === "transit" && withBicycle && o.takeBikeOnTransit === false) return false;
  return bicycleLegAllowed(leg, o.busPreference, withBicycle ? o.bicycleScope : "all-transit", withBicycle ? o.fareProfile : undefined);
};
export type Stop = { id: string; name: string; lat: number; lon: number; kind?: string };
export type Edge = { id: string; from: string; to: string; leg: TransitLeg };
export type Network = { stops: Map<string, Stop>; edges: Map<string, Edge>; cycling?: Map<string, CyclingRoute | null>;
  /** Raw checked candidates for acquisition readiness only; solver choices retain the path policy. */
  acquisitionCycling?: Map<string, CyclingRoute[]>;
  walking?: Map<string, WalkingRoute | null>;
  /** Up to three already checked paths per directed link; no additional acquisition. */
  cyclingVariants?: Map<string, CyclingRoute[]> };
export const emptyNetwork = (): Network => ({ stops: new Map(), edges: new Map() });
/** Stop-ID aliases and unchecked provider snaps cannot move a fixed bicycle.
 * Checked pedestrian approaches remain part of a cycling link's geometry. */
export function bicycleActionLinkChecked(route: CyclingRoute | WalkingRoute | null | undefined, from: Place | Stop, to: Place | Stop) {
  if (!("label" in from && bicycleStopAction(from)) && !("label" in to && bicycleStopAction(to))) return true;
  if (!route) return false;
  const approaches = "endpointWalking" in route ? route.endpointWalking : undefined;
  const first = approaches?.start?.points[0] ?? route.points[0];
  const last = approaches?.end?.points.at(-1) ?? route.points.at(-1);
  if (!first || !last) return route.minutes === 0 && haversineKm(from, to) < .0005;
  if (Math.max(haversineKm(from, first), haversineKm(last, to)) * 1000 > ENDPOINT_MATCH_TOLERANCE_METRES) return false;
  if (route.startGapM > ENDPOINT_MATCH_TOLERANCE_METRES && !approaches?.start
    || route.endGapM > ENDPOINT_MATCH_TOLERANCE_METRES && !approaches?.end) return false;
  return [approaches?.start, approaches?.end].every(approach => !approach
    || Math.max(approach.startGapM, approach.endGapM) <= ENDPOINT_MATCH_TOLERANCE_METRES);
}
export function cyclingLink(network: Network, from: Point & { id?: string; stopId?: string }, to: Point & { id?: string; stopId?: string }, pace?: CyclingPace) {
  if (network.cycling) {
    const route = cachedCycling(network.cycling, from, to);
    return { minutes: route?.minutes ?? Infinity, distanceKm: route?.distanceKm ?? Infinity, route: route ?? undefined };
  }
  const distanceKm = (from.stopId ?? from.id) && (from.stopId ?? from.id) === (to.stopId ?? to.id) ? 0 : haversineKm(from, to);
  return { minutes: cyclingMinutes(distanceKm, pace), distanceKm, route: undefined };
}
const pathKeys = new WeakMap<CyclingRoute, string>();
/** Distinguish equal-time paths in journey identity without retaining geometry in IDs. */
export function cyclingPathKey(route?: CyclingRoute) {
  if (!route) return "";
  let key = pathKeys.get(route);
  if (!key) {
    const input = JSON.stringify([route.distanceKm, route.minutes, route.ascentM,
      route.points.map(p => [p.lat, p.lon]), route.sections.map(s => [s.startM, s.endM, s.tags])]);
    let first = 2166136261, second = 5381;
    for (let i = 0; i < input.length; i++) { first = Math.imul(first ^ input.charCodeAt(i), 16777619); second = Math.imul(second, 33) ^ input.charCodeAt(i); }
    key = `${(first >>> 0).toString(36)}-${(second >>> 0).toString(36)}`;
    pathKeys.set(route, key);
  }
  return key;
}
export function cyclingChoices(network: Network, from: Point & { id?: string; stopId?: string }, to: Point & { id?: string; stopId?: string }, pace?: CyclingPace) {
  const ordinary = cyclingLink(network, from, to, pace);
  if (!network.cyclingVariants?.size || samePlace(from, to)) return [ordinary];
  const variants = network.cyclingVariants.get(cyclingKey(from, to))
    ?? [...network.cyclingVariants.values()].find(routes => routes.some(r => samePlace(r.from, from) && samePlace(r.to, to))) ?? [];
  const routes = [...new Map([ordinary.route, ...variants].map(r => r && cyclingForEndpoints(r, from, to)).filter((r): r is CyclingRoute => !!r && !r.blocked)
    .map(route => [cyclingPathKey(route), route])).values()].slice(0, 3);
  return routes.length ? routes.map(route => ({ minutes: route.minutes, distanceKm: route.distanceKm, route })) : [ordinary];
}
export const atEndpoint = (stop: Stop, point: Place, network?: Network, direction: "access" | "egress" = "access", o?: Options): Station => {
  if (o && endpointIsWalking(o, direction)) {
    const route = direction === "access" ? cachedWalking(network?.walking, point, stop) : cachedWalking(network?.walking, stop, point);
    return { ...stop, distanceKm: route?.distanceKm ?? Infinity, bikeMinutes: 0, walkMinutes: route?.minutes ?? Infinity, cyclingRoute: undefined, walkingRoute: route };
  }
  if (network?.cycling) {
    const link = direction === "access" ? cyclingLink(network, point, stop) : cyclingLink(network, stop, point);
    return { ...stop, distanceKm: link.distanceKm, bikeMinutes: cyclingEffort(link.route, link.minutes).bike, walkMinutes: cyclingEffort(link.route, link.minutes).walk, walkingRoute: undefined, cyclingRoute: link.route };
  }
  const distanceKm = point.stopId === stop.id ? 0 : haversineKm(stop, point);
  return { ...stop, distanceKm, bikeMinutes: cyclingMinutes(distanceKm, o?.cyclingPace), walkMinutes: 0, walkingRoute: undefined };
};

export function endpointChoices(stop: Stop, point: Place, network: Network, direction: "access" | "egress", o: Options): Station[] {
  if (endpointIsWalking(o, direction) || !network.cyclingVariants?.size) return [atEndpoint(stop, point, network, direction, o)];
  const choices = direction === "access" ? cyclingChoices(network, point, stop, o.cyclingPace) : cyclingChoices(network, stop, point, o.cyclingPace);
  return choices.map(link => { const effort = cyclingEffort(link.route, link.minutes);
    return { ...stop, distanceKm: link.distanceKm, bikeMinutes: effort.bike, walkMinutes: effort.walk, cyclingRoute: link.route };
  });
}

export function validateOptions(o: Options) {
  if (o.fareProfile && (!validTravelProfile(o.fareProfile) || !["full","half-fare","ga"].includes(o.fareProfile.passenger) || typeof o.fareProfile.annualBikePass!=="boolean")) throw new Error("Invalid passenger or bicycle profile.");
  if (o.walkingOnly !== undefined && typeof o.walkingOnly !== "boolean") throw new Error("Invalid bicycle availability.");
  if (o.walkingOnly && (o.takeBikeOnTransit !== false || o.maxBikeMinutes !== 0 || (o.minBikeMinutes ?? 0) !== 0))
    throw new Error("A parked bicycle cannot be used before collection.");
  if (o.minBikeMinutes !== undefined && (!Number.isInteger(o.minBikeMinutes) || o.minBikeMinutes < 0 || o.minBikeMinutes > o.maxBikeMinutes))
    throw new Error("The cycling minimum must be a whole number from 0 to the cycling maximum.");
  if (o.objectives !== undefined && (!Array.isArray(o.objectives) || !o.objectives.length
    || o.objectives.some(value => value !== "least-cycling" && !JOURNEY_OBJECTIVES.includes(value)) || new Set(o.objectives).size !== o.objectives.length))
    throw new Error("Choose at least one valid journey objective, without duplicates.");
  if (o.arriveBy !== undefined && (typeof o.arriveBy !== "string" || !/T.*(?:Z|[+-]\d\d:\d\d)$/.test(o.arriveBy) || !Number.isFinite(Date.parse(o.arriveBy))))
    throw new Error("Choose a valid arrival date and time.");
  if (o.hills) validateHills(o.hills);
  if (o.climbOptimization !== undefined && typeof o.climbOptimization !== "boolean") throw new Error("Invalid climbing optimization.");
  if (o.cyclingPosition !== undefined && !["anywhere", "start-only", "end-only"].includes(o.cyclingPosition)) throw new Error("Invalid cycling position.");
  if (o.cyclingFinished !== undefined && typeof o.cyclingFinished !== "boolean") throw new Error("Invalid cycling continuation phase.");
  if (o.takeBikeOnTransit !== undefined && typeof o.takeBikeOnTransit !== "boolean") throw new Error("Invalid bicycle carriage choice.");
  if (o.bicycleAtOrigin !== undefined && typeof o.bicycleAtOrigin !== "boolean") throw new Error("Invalid bicycle starting location.");
  if (o.rainMode !== undefined && typeof o.rainMode !== "boolean") throw new Error("Invalid rain-mode preference.");
  validateBicyclePickup(o);
  if (o.maxWalkingMinutes !== undefined && o.maxWalkingMinutes !== "unlimited"
    && (typeof o.maxWalkingMinutes !== "number" || !Number.isInteger(o.maxWalkingMinutes) || o.maxWalkingMinutes < 0 || o.maxWalkingMinutes > 60))
    throw new Error("Walking sections must be unlimited or between 0 and 60 minutes.");
  if (o.maxCyclingTransfers !== undefined && (!Number.isInteger(o.maxCyclingTransfers) || o.maxCyclingTransfers < 0 || o.maxCyclingTransfers > 2)) throw new Error("Cycling connections must be a whole number from 0 to 2.");
  if (o.cyclingRoutePreference !== undefined && !ROUTE_PREFERENCES.includes(o.cyclingRoutePreference)) throw new Error("Invalid cycling route preference.");
  if (o.followSignedRoutes !== undefined && typeof o.followSignedRoutes !== "boolean") throw new Error("Invalid signed cycling route preference.");
  if (o.cyclingPace) validateCyclingPace(o.cyclingPace);
  const bounds: [keyof Options, number, number][] = [
    ["maxBikeMinutes", 0, 1440], ["maxAccessMinutes", 0, 1440], ["maxEgressMinutes", 0, 1440],
    ["maxIntermediateMinutes", 0, 1440], ["maxBoardings", 0, 8], ["horizonMinutes", 30, 1440],
    ["boardingMinutes", 0, 15], ["extraTimeMinutes", 0, 1440],
  ];
  for (const [key, min, max] of bounds) {
    const value = o[key];
    if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
      throw new Error(`${key} must be a whole number between ${min} and ${max}.`);
    }
  }
  if (!["none", "start", "end", "both"].includes(o.endpointPreference)) throw new Error("Invalid endpoint preference.");
  if (!["known-rules", "include-unknown", "no-buses"].includes(o.busPreference)) throw new Error("Invalid bus preference.");
  if (o.bicycleScope !== undefined && !BICYCLE_SCOPES.includes(o.bicycleScope)) throw new Error("Invalid bicycle permission scope.");
}

export function metrics(j: Journey, threshold = 6) {
  const climb = journeyClimb(j, threshold);
  const duration = (l: TransitLeg) => l.departure && l.arrival
    ? Math.max(0, (l.arrival.getTime() - l.departure.getTime()) / 60_000) : 0;
  const boardings = j.transitLegs.filter(l => l.mode === "transit").length;
  const first = j.transitLegs.findIndex(l => l.mode === "transit");
  const last = j.transitLegs.reduce((found, l, i) => l.mode === "transit" ? i : found, -1);
  const walking = (legs: TransitLeg[]) => legs.reduce((sum, l) => sum + (l.mode === "walk" ? duration(l) : l.mode === "bike" ? cyclingEffort(l.cyclingRoute, duration(l)).walk : 0), 0);
  const biking = (legs: TransitLeg[]) => legs.filter(l => l.mode === "bike").reduce((sum, l) => sum + cyclingEffort(l.cyclingRoute, duration(l)).bike, 0);
  const middle = biking(j.transitLegs.slice(first + 1, last));
  const walk = walking(j.transitLegs) + (j.originStation.walkMinutes ?? 0) + (j.destinationStation.walkMinutes ?? 0), bike = j.originStation.bikeMinutes + biking(j.transitLegs) + j.destinationStation.bikeMinutes;
  return { ascent: climb.unknown ? Infinity : climb.ascent, steepM: climb.unknown ? Infinity : climb.steepM,
    excessM: climb.unknown ? Infinity : climb.excessM, time: j.totalMinutes, leave: -j.startTime.getTime(), bike, walk, active: bike + walk,
    start: j.originStation.bikeMinutes, end: j.destinationStation.bikeMinutes, middle, boardings,
    activeStart: j.originStation.bikeMinutes + walking(j.transitLegs.slice(0, Math.max(0, first))) + biking(j.transitLegs.slice(0, Math.max(0, first))),
    activeEnd: j.destinationStation.bikeMinutes + walking(j.transitLegs.slice(last + 1)) + biking(j.transitLegs.slice(last + 1)) };
}
export const dominates = (a: number[], b: number[]) => a.every((v, i) => v <= b[i]) && a.some((v, i) => v < b[i]);
export function pareto(journeys: Journey[], endpoint: EndpointPreference = "none", options?: Options): Journey[] {
  const vector = (j: Journey) => {
    const m = metrics(j);
    const clock = options ? journeyClock(j, options.boardingMinutes) : null;
    // Actual journey duration is a final comparison tie-break even for a
    // depart-at request: equal arrivals can have different feasible starts.
    return [clock ? +clock.arrival / 60_000 : m.time, ...(clock ? [clock.journeyMinutes] : []), m.active, m.boardings,
      ...(options ? objectiveResources(j.transitLegs, options, [{ route: j.originStation.cyclingRoute, minutes: endpointMinutes(j.originStation), walkingMinutes: j.originStation.walkMinutes }, { route: j.destinationStation.cyclingRoute, minutes: endpointMinutes(j.destinationStation), walkingMinutes: j.destinationStation.walkMinutes }]) : []),
      ...(options?.arriveBy ? [-+clock!.departure] : []), ...(options && hillSearch(options) ? climbVector(journeyClimb(j, options.hills?.maxUphillPercent), options.hills?.mode === "gentler") : []),
      ...(["start", "both"].includes(endpoint) ? [m.activeStart] : []), ...(["end", "both"].includes(endpoint) ? [m.activeEnd] : [])];
  };
  const unique = [...new Map(journeys.map(j => [j.id, j])).values()];
  const vectors = unique.map(vector);
  const fareKeys = unique.map(j => options ? farePathKey(j.transitLegs, options) : "");
  return unique.filter((_, i) => !vectors.some((v, k) => k !== i
    && fareKeys[i] === fareKeys[k] && dominates(v, vectors[i])));
}
export type Proposal = { journey: Journey; categories: string[]; extraMinutes: number; cyclingSaved: number; activeSaved: number; climbingSaved?: number; explanations?: string[] };
export function objectiveComparison(journeys: Journey[], o: Options) {
  const mixed = [...new Map(journeys.filter(j => j.transitLegs.some(leg => leg.mode === "transit")
    && ((o.minBikeMinutes ?? 0) <= 0 || metrics(j).bike + 1e-9 >= o.minBikeMinutes!)
    && (!o.arriveBy || +j.startTime + j.totalMinutes * 60_000 <= Date.parse(o.arriveBy))).map(j => [j.id, j])).values()];
  const clocks = new Map(mixed.map(j => [j, journeyClock(j, o.boardingMinutes)]));
  const measure = (j: Journey) => o.arriveBy ? -+clocks.get(j)!.departure : +clocks.get(j)!.arrival;
  const fastest = [...mixed].sort((a, b) => measure(a) - measure(b)
    || clocks.get(a)!.journeyMinutes - clocks.get(b)!.journeyMinutes
    || metrics(a).active - metrics(b).active || metrics(a).boardings - metrics(b).boardings || a.id.localeCompare(b.id))[0];
  const allowance = fastest ? journeyAllowance(clocks.get(fastest)!.journeyMinutes) : 0;
  const extraTime = (j: Journey) => fastest ? (measure(j) - measure(fastest)) / 60_000 : Infinity;
  return { fastest, allowance, extraTime, clocks, pool: mixed.filter(j => extraTime(j) <= allowance + 1e-9) };
}
export function objectiveCandidatePool(journeys: Journey[], o: Options) {
  return objectiveComparison(journeys, o).pool;
}
export function categorize(journeys: Journey[], o: Options, fares?: ObjectiveFareContext): Proposal[] {
  const metricCache = new Map<Journey, ReturnType<typeof metrics>>();
  const measured = (journey: Journey) => {
    let value = metricCache.get(journey);
    if (!value) {
      const clock = journeyClock(journey, o.boardingMinutes);
      value = { ...metrics(journey, o.hills?.maxUphillPercent), time: +clock.arrival / 60_000, leave: -+clock.departure };
      metricCache.set(journey, value);
    }
    return value;
  };
  // Pure cycling never competes for the mixed-journey categories.
  const comparison = objectiveComparison(journeys, o), mixed = comparison.pool;
  if (!mixed.length) return [];
  const compare = (keys: (keyof ReturnType<typeof metrics>)[]) => (a: Journey, b: Journey) => {
    const am = measured(a), bm = measured(b);
    for (const key of keys) if (am[key] !== bm[key]) return am[key] - bm[key];
    return a.id.localeCompare(b.id);
  };
  const { fastest, extraTime, allowance } = comparison;
  const policyCache = new Map(mixed.map(journey => [journey, journeyCyclingPolicy(journey)]));
  const trafficCache = new Map(mixed.map(journey => [journey, journeyTraffic(journey, o.rainMode)]));
  const slopeCache = new Map(mixed.map(journey => [journey, journeyClimb(journey, o.hills?.maxUphillPercent)]));
  // These preferences refine a requested objective; they never silently spend
  // another time allowance or purchase a worse non-time primary score.
  const policyCompare = (a: Journey, b: Journey) => {
    const ap = policyCache.get(a)!, bp = policyCache.get(b)!;
    let delta = 0;
    if (o.cyclingRoutePreference === "simplest") {
      delta = ap.missingRoute - bp.missingRoute || ap.unknownTurns - bp.unknownTurns || ap.turns - bp.turns;
    } else if (o.cyclingRoutePreference === "lower-stress") {
      delta = trafficIntensity(trafficCache.get(a)!) - trafficIntensity(trafficCache.get(b)!);
    }
    if (delta) return delta;
    if (o.rainMode) {
      delta = ap.missingRoute - bp.missingRoute || ap.rainSusceptibleM + ap.rainUnknownM - bp.rainSusceptibleM - bp.rainUnknownM
        || ap.rainUnknownM - bp.rainUnknownM;
      if (delta) return delta;
    }
    if (o.hills?.mode === "gentler") {
      const ac = slopeCache.get(a)!, bc = slopeCache.get(b)!;
      delta = ac.unknown - bc.unknown || ac.excessM - bc.excessM || ac.steepM - bc.steepM || ac.ascent - bc.ascent;
      if (delta) return delta;
    }
    if (o.followSignedRoutes) return ap.missingRoute - bp.missingRoute || ap.unsignedM - bp.unsignedM;
    return 0;
  };
  const timeTie = (a: Journey, b: Journey) => extraTime(a) - extraTime(b)
    || comparison.clocks.get(a)!.journeyMinutes - comparison.clocks.get(b)!.journeyMinutes
    || measured(a).active - measured(b).active || policyCache.get(a)!.metres - policyCache.get(b)!.metres || a.id.localeCompare(b.id);
  const frontier = pareto(mixed, o.endpointPreference, o);
  // Equal-arrival journeys can differ in actual departure and active time. The
  // common allowance and the Fastest card must use exactly the same reference.
  if (!frontier.includes(fastest)) frontier.push(fastest);
  const window = `Compared within ${Math.round(allowance * 10) / 10} minutes ${o.arriveBy ? "before the latest eligible departure" : "of the earliest eligible arrival"}: 25% of the reference journey's actual travel time, capped at 2 hours. Waiting before leaving is excluded.`;
  const definitions: [string, (keyof ReturnType<typeof metrics>)[]][] = [];
  // Explicit selection is authoritative. Retain old extra-card behaviour only
  // for legacy callers that have not supplied an objective selection.
  const legacyExtras = !o.objectives?.length;
  if (wantsObjective(o, "fastest")) definitions.push([o.arriveBy ? "Leave latest" : "Fastest", o.arriveBy ? ["leave", "time", "active", "boardings"] : ["time", "active", "boardings"]]);
  if (legacyExtras && ["start", "both"].includes(o.endpointPreference)) definitions.push(["Least cycling or walking at start", ["activeStart", "time", "active", "boardings"]]);
  if (legacyExtras && ["end", "both"].includes(o.endpointPreference)) definitions.push(["Least cycling or walking at arrival", ["activeEnd", "time", "active", "boardings"]]);
  if (legacyExtras && o.hills?.mode === "gentler") definitions.push(["Gentlest cycling", ["excessM", "steepM", "ascent", "time"]]);
  const proposals = new Map<string, Proposal>();
  const add = (winner: Journey | undefined, category: string, explanation?: string) => {
    if (!winner) return;
    explanation = [explanation, category !== "Fastest" && category !== "Leave latest" ? window : ""].filter(Boolean).join(" ") || undefined;
    const existing = proposals.get(winner.id);
    if (existing) { existing.categories.push(category); if (explanation) (existing.explanations ??= []).push(explanation); }
    else proposals.set(winner.id, { journey: winner, categories: [category], extraMinutes: extraTime(winner),
      cyclingSaved: measured(fastest).bike - measured(winner).bike,
      activeSaved: measured(fastest).active - measured(winner).active, ...(explanation ? { explanations: [explanation] } : {}) });
  };
  for (const [category, keys] of definitions) {
    if (category === "Fastest" || category === "Leave latest") { add(fastest, category); continue; }
    const eligible = category === "Gentlest cycling"
      ? frontier.filter(j => !journeyClimb(j, o.hills?.maxUphillPercent).unknown) : frontier;
    const winner = [...eligible].sort(compare(keys))[0];
    add(winner, category);
  }
  // One subordinate comparison, only when requested via path/trip preferences.
  // Keep the actual Fastest reference visible and merge coincident winners.
  if (wantsObjective(o, "fastest") && hasCyclingRefinement(o)) {
    const candidates = frontier.filter(journey => measured(journey).bike > 0
      && (o.cyclingRoutePreference !== "lower-stress" || Number.isFinite(trafficIntensity(trafficCache.get(journey)!))));
    const preferred = candidates.sort((a, b) => policyCompare(a, b) || timeTie(a, b))[0];
    if (preferred && policyCompare(preferred, fastest) < 0) {
      const notes = [
        "Cycling preferences within the original complete-journey allowance; Fastest remains the unchanged reference.",
        o.cyclingRoutePreference === "simplest" ? "Fewest known cycling turns is protected before secondary preferences." : "",
        o.cyclingRoutePreference === "lower-stress" ? "Lowest total mapped cycling stress, then your other cycling preferences." : "",
        o.rainMode ? "Rain mode first reduces mapped soft/rough unpaved and unverified surface metres, without predicting current conditions." : "",
        o.hills?.mode === "gentler" ? `Then prefer fewer uphill sections above ${o.hills.maxUphillPercent}%.` : "",
        o.followSignedRoutes ? "Then reduce distance outside a continuous mapped cycling-network stretch; adding signed distance alone gives no credit." : "",
      ].filter(Boolean).join(" ");
      add(preferred, "Preferred cycling", notes);
    }
  }
  if (wantsObjective(o, "fewer-boardings")) {
    const score = (j: Journey) => extraTime(j) + BOARDING_COMPROMISE.minutesPerBoarding * measured(j).boardings;
    const winner = [...frontier].sort((a, b) => score(a) - score(b) || policyCompare(a, b) || timeTie(a, b))[0];
    const saved = winner ? measured(fastest).boardings - measured(winner).boardings : 0;
    add(winner, "Fewer boardings", saved > 0 ? `${saved} fewer boarding${saved === 1 ? "" : "s"}; the compromise values each avoided boarding at ${BOARDING_COMPROMISE.minutesPerBoarding} minutes.`
      : `No worthwhile reduction in boardings was found with ${BOARDING_COMPROMISE.minutesPerBoarding} minutes per avoided boarding inside the shared allowance.`);
  }
  if (wantsObjective(o, "less-traffic")) {
    const traffic = trafficCache;
    const eligible = frontier.filter(j => Number.isFinite(trafficIntensity(traffic.get(j)!)));
    const winner = eligible.sort((a, b) => trafficIntensity(traffic.get(a)!) - trafficIntensity(traffic.get(b)!)
      || policyCompare(a, b) || timeTie(a, b))[0];
    const evidence = winner ? traffic.get(winner)! : null;
    const mapped = evidence ? [`${evidence.roadCrossings} road crossing${evidence.roadCrossings === 1 ? "" : "s"}`,
      `${evidence.railCrossings} rail crossing${evidence.railCrossings === 1 ? "" : "s"}`,
      ...(evidence.unclassifiedCrossings ? [`${evidence.unclassifiedCrossings} unclassified crossing${evidence.unclassifiedCrossings === 1 ? "" : "s"}`] : []),
      `${Math.round(evidence.embeddedRailM)} m along exposed tracks`].join(", ") : "";
    add(winner, "Relaxed cycling", "Lowest total mapped cycling stress within the whole-trip allowance."
      + (evidence ? ` Mapped: ${mapped}. Crossing and track details may be incomplete.` : "")
      + (evidence && (evidence.missingSpeedM || evidence.missingSurfaceM)
        ? ` Missing speed limits (${Math.round(evidence.missingSpeedM)} m) and surfaces (${Math.round(evidence.missingSurfaceM)} m) receive conservative estimates.` : ""));
  }
  if (wantsObjective(o, "less-effort")) {
    const effort = new Map(frontier.map(j => [j, journeyEffort(j)]));
    const eligible = frontier.filter(j => effort.get(j)!.unknown === 0);
    const winner = eligible.sort((a, b) => effort.get(a)!.score - effort.get(b)!.score
      || policyCompare(a, b) || timeTie(a, b))[0];
    add(winner, "Less effort", "Lowest relative effort: hill-aware riding minutes + twice walking/pushing minutes + twice carrying minutes again (four times in total). Riding pace already accounts for climbing and electric assistance, so ascent is not charged twice. Requires complete cycling elevation. These handling weights are a planning preference, not calories or measured exertion.");
  }
  if (wantsObjective(o, "fewer-reservations")) {
    const r = (j: Journey) => reservationMetrics(j.transitLegs, o.takeBikeOnTransit !== false, o.fareProfile);
    const eligible = frontier.filter(j => !r(j).unknown && !r(j).prohibited);
    const winner = eligible.sort((a, b) => r(a).required - r(b).required || policyCompare(a, b) || timeTie(a, b))[0];
    if (winner) add(winner, "Fewer mandatory bicycle reservations", o.takeBikeOnTransit === false
      ? "Your bicycle stays off public transport, so no bicycle reservation is needed."
      : `${r(winner).required} service${r(winner).required === 1 ? " requires" : "s require"} a bicycle reservation. Compared only where all reservation rules are known; this does not check remaining spaces or count separate bookings.`);
  }
  if (wantsObjective(o, "cheapest")) {
    const priced = mixed.map(journey => ({ journey, price: checkedJourneyPrice(journey, o, fares) })).filter(p => p.price !== null && Number.isFinite(p.price));
    const winner = priced.sort((a, b) => a.price! - b.price! || policyCompare(a.journey, b.journey) || timeTie(a.journey, b.journey))[0];
    if (winner) add(winner.journey, "Lowest checked flexible price", `CHF ${winner.price!.toFixed(2)} additional cost with flexible tickets, including passenger, bicycle and required reservations. Lowest complete flexible total in the sampled alternatives; incomplete fares cannot win. A cheaper train-specific ticket may be shown separately. Online quotes are test estimates.`);
  }
  if (legacyExtras && o.climbOptimization) {
    const alternatives = frontier.flatMap(journey => {
      const tradeoff = climbingTradeoff(comparison.clocks.get(fastest)!.journey, { ...comparison.clocks.get(journey)!.journey,
        totalMinutes: comparison.clocks.get(fastest)!.journeyMinutes + extraTime(journey) }, allowance, !!o.arriveBy);
      return tradeoff ? [{ journey, ...tradeoff }] : [];
    }).sort((a, b) => a.score - b.score || extraTime(a.journey) - extraTime(b.journey)
      || compare(["time", "active", "boardings"])(a.journey, b.journey));
    const winner = alternatives[0];
    if (winner) {
      const existing = proposals.get(winner.journey.id);
      if (existing) { add(winner.journey, "Reduce climbing"); existing.climbingSaved = winner.savedMetres; }
      else proposals.set(winner.journey.id, { journey: winner.journey, categories: ["Reduce climbing"],
        extraMinutes: extraTime(winner.journey), climbingSaved: winner.savedMetres,
        cyclingSaved: measured(fastest).bike - measured(winner.journey).bike,
        activeSaved: measured(fastest).active - measured(winner.journey).active,
        explanations: [window] });
    }
  }
  return [...proposals.values()];
}

type Label = {
  startedAt: number;
  stop: string; time: number; bike: number; walk: number; accessActive: number; egressWalk: number; boardings: number; middle: number;
  climb: Climb; needsTransit: boolean; access: Station; legs: TransitLeg[]; alive: boolean;
  vector?: number[];
  originClock?: PrefixOriginClock;
};
export type Solution = { journeys: Journey[]; reachable: Label[]; explored: number; retained: number; limited: boolean };

/** Latest origin departure for each possible first timed edge. This retains the
 * existing forward, connection-specific boarding checks rather than reversing
 * directed paths or transferring platform rules to the wrong service. */
function accessDepartureTimes(edges: readonly Edge[], stop: Stop, cyclingMinutes: number, earliest: Date, o: Options): number[] {
  const deadline = Date.parse(o.arriveBy!);
  const lower = Math.max(+earliest, deadline - o.horizonMinutes * 60_000);
  return [...new Set(edges.flatMap(({ leg }) => {
    if (!leg.departure || !leg.arrival || +arrivalTime(leg)! > deadline) return [];
    const allowance = leg.mode === "transit" ? boardingCheck([], leg, +leg.departure, o.boardingMinutes, stop).minutes : 0;
    const time = +departureTime(leg)! - (cyclingMinutes + allowance) * 60_000;
    return Number.isFinite(time) && time >= lower && time <= deadline ? [time] : [];
  }))].sort((a, b) => b - a);
}

/** Ordered visits may precede the first boarding. Generate seeds for every
 * checked cycling prefix; all complete paths still undergo the usual solver. */
export function arrivalDepartureSeeds(network: Network, points: Place[], earliest: Date, o: Options): number[] {
  const times = new Set<number>();
  const possession = bicyclePossessionAtStages(points, o);
  points = points.map(bicycleRoutingPoint);
  const optionsAt = (stage: number): Options => ({ ...o, bicycleAtOrigin: possession[stage],
    bicyclePickup: undefined, bicycleCollectedAt: undefined });
  let prefixes = [{ minutes: 0, bike: 0 }];
  for (let stage = 0; stage < points.length; stage++) {
    if (stage) {
      const walking = endpointIsWalking(optionsAt(stage - 1), "access");
      const walkRoute = walking ? cachedWalking(network.walking, points[stage - 1], points[stage]) : undefined;
      const choices = walking ? [{ minutes: bicycleActionLinkChecked(walkRoute, points[stage - 1], points[stage]) ? walkRoute?.minutes ?? Infinity : Infinity, route: undefined }]
        : cyclingChoices(network, points[stage - 1], points[stage], o.cyclingPace);
      const eligible = choices.filter(link => walking ? link.minutes <= walkingLimit(o)
        : bicycleActionLinkChecked(link.route, points[stage - 1], points[stage])
          && cyclingFits(link.route, Math.max(o.maxAccessMinutes, o.maxEgressMinutes), walkingLimit(o), link.minutes));
      prefixes = [...new Map(prefixes.flatMap(prefix => eligible.map(link => ({ minutes: prefix.minutes + link.minutes + (points[stage].visit?.minutes ?? 0),
        bike: prefix.bike + (walking ? 0 : cyclingEffort(link.route, link.minutes).bike) })))
        .filter(prefix => Number.isFinite(prefix.minutes) && prefix.bike <= o.maxBikeMinutes)
        .map(prefix => [JSON.stringify(prefix), prefix])).values()];
    }
    if (!prefixes.length) break;
    if (stage === points.length - 1) {
      // A declared action journey may be walk -> pickup -> ride without transit.
      // Seed its latest departure as well as seeds tied to actual services.
      if (hasBicycleStopActions(points) || o.cyclingFinished) for (const prefix of prefixes) {
        const time = Date.parse(o.arriveBy!) - prefix.minutes * 60_000;
        if (cyclingDurationFits(prefix.bike, o) && time >= +earliest && prefix.minutes <= o.horizonMinutes) times.add(time);
      }
      break;
    }
    const stageOptions = optionsAt(stage);
    for (const stop of network.stops.values()) {
      const edges = [...network.edges.values()].filter(e => e.from === stop.id && e.leg.departure && e.leg.arrival
        && arrivalTime(e.leg)! >= departureTime(e.leg)! && ["transit", "walk"].includes(e.leg.mode)
        && journeyLegAllowed(e.leg, stageOptions, possession[stage]));
      if (!edges.length) continue;
      for (const station of endpointChoices(stop, points[stage], network, "access", stageOptions)) {
        if (!endpointFits(station, stageOptions, "access")
          || !bicycleActionLinkChecked(station.walkingRoute ?? station.cyclingRoute, points[stage], stop)) continue;
        for (const prefix of prefixes) {
          if (prefix.bike + station.bikeMinutes > o.maxBikeMinutes) continue;
          for (const time of accessDepartureTimes(edges, stop, prefix.minutes + endpointMinutes(station), earliest, o)) times.add(time);
        }
      }
    }
  }
  return [...times].sort((a, b) => b - a);
}

// Multi-label time-dependent search over the supplied finite timetable graph.
// Each transit edge is one complete boarding-to-alighting ride, so onboard
// state is compressed out; pass-stop prefixes are alternative exits, not transfers.
export function solve(network: Network, origin: Place, destination: Place, start: Date,
  o: Options, mode: ModelMode, labelLimit = 50_000): Solution {
  validateOptions(o);
  bicyclePossessionAtStages([origin, destination], o);
  if (!Number.isFinite(start.getTime())) throw new Error("Invalid departure time.");
  // A fixed pickup needs the stage-aware solver. This solver must not invent
  // a waiting bicycle at whichever alighting station happens to be quickest.
  if (requiresBicyclePickup(o)) return { journeys: [], reachable: [], explored: 0, retained: 0, limited: false };
  const horizon = o.arriveBy ? Date.parse(o.arriveBy) : start.getTime() + o.horizonMinutes * 60_000;
  const transferLimit = cyclingTransferLimit(o, mode);
  const outgoing = new Map<string, Edge[]>();
  // A solve is synchronous: effective vehicle times cannot change mid-search.
  const vehicleTimes = new Map<TransitLeg, { departure: number; arrival: number }>();
  const transferSensitive = [...network.edges.values()].some(e => e.leg.transferRules?.length || e.leg.stationArrival?.id || e.leg.stationDeparture?.id);
  for (const edge of network.edges.values()) {
    const l = edge.leg;
    if (!l.departure || !l.arrival || !Number.isFinite(l.departure.getTime()) ||
      !Number.isFinite(l.arrival.getTime()) || arrivalTime(l)! < departureTime(l)! ||
      !["transit", "walk"].includes(l.mode) || !journeyLegAllowed(l, o, hasOriginBicycle(o))) continue;
    if (!network.stops.has(edge.from) || !network.stops.has(edge.to)) continue;
    if (l.mode === "transit") vehicleTimes.set(l, { departure: +departureTime(l)!, arrival: +arrivalTime(l)! });
    const list = outgoing.get(edge.from) ?? [];
    list.push(edge); outgoing.set(edge.from, list);
  }
  const cycling = new Map<string, { stop: Stop; minutes: number; route?: CyclingRoute }[]>();
  const boardingStops = [...network.stops.values()].filter(s => outgoing.get(s.id)?.some(e => e.leg.mode === "transit"));
  const labels = new Map<string, Label[]>(), queue: Label[] = [];
  let limited = false;
  const computeVector = (l: Label) => [l.time, -l.originClock!.departure, l.bike, l.bike + l.walk, l.boardings, l.accessActive, l.egressWalk,
      ...cyclingMinimumResource(l.bike, o),
      ...objectiveResources(l.legs, o, [{ route: l.access.cyclingRoute, minutes: endpointMinutes(l.access), walkingMinutes: l.access.walkMinutes }]),
      ...(hillSearch(o) ? climbVector(l.climb, o.hills?.mode === "gentler") : [])];
  const add = (label: Label) => {
    if (label.time > horizon || label.bike > o.maxBikeMinutes || label.boardings > o.maxBoardings) return;
    // A fixed first service makes canonical departure extension-invariant;
    // derived labels can reuse that cached resource. Refresh flexible prefixes.
    if (!label.originClock?.anchored) label.originClock = prefixOriginClock(label, o.boardingMinutes);
    const key = `${label.stop}|${label.middle}|${label.needsTransit}|${label.originClock.context}|${transferSensitive ? transferContextKey(label.legs) : ""}|${farePathKey(label.legs, o)}`;
    const bucket = labels.get(key) ?? [];
    // Keep cycling as a resource as well as total active travel as an objective.
    // A lower active total can use more cycling and leave less budget for later.
    // Endpoint attributes must also survive pruning for optional categories.

    // Derived labels spread their parent: always overwrite the inherited vector.
    // Only already-inserted bucket members may reuse their computed resources.
    const v = label.vector = computeVector(label);
    if (bucket.some(l => l.vector!.every((x, i) => x <= v[i]))) return;
    if (queue.length >= labelLimit) { limited = true; return; }
    let retained = 0;
    for (const l of bucket) {
      if (dominates(v, l.vector!)) l.alive = false;
      else bucket[retained++] = l;
    }
    bucket.length = retained; bucket.push(label);
    labels.set(key, bucket); queue.push(label);
  };
  for (const stop of network.stops.values()) {
    if (!outgoing.has(stop.id)) continue;
    for (const access of endpointChoices(stop, origin, network, "access", o)) {
    const accessMinutes = endpointMinutes(access);
    if (endpointFits(access, o, "access")) for (const startedAt of o.arriveBy
      ? accessDepartureTimes(outgoing.get(stop.id)!, stop, accessMinutes, start, o) : [+start]) add({ stop: stop.id, startedAt,
      time: startedAt + accessMinutes * 60_000, bike: access.bikeMinutes,
      walk: access.walkMinutes ?? 0, accessActive: accessMinutes, egressWalk: 0,
      boardings: 0, middle: 0, climb: routeClimb(access.cyclingRoute, access.bikeMinutes, o.hills?.maxUphillPercent), needsTransit: true, access, legs: [], alive: true });
    }
  }
  let explored = 0;
  for (let index = 0; index < queue.length; index++) {
    const current = queue[index];
    if (!current.alive) continue;
    explored++;
    for (const original of outgoing.get(current.stop) ?? []) {
      const vehicle = vehicleTimes.get(original.leg);
      if (vehicle && (vehicle.departure < current.time || vehicle.arrival > horizon || current.boardings >= o.maxBoardings)) continue;
      const edge = { ...original, leg: moveAfter(original.leg, current.time) };
      const departure = vehicle?.departure ?? +departureTime(edge.leg)!, arrival = vehicle?.arrival ?? +arrivalTime(edge.leg)!;
      if (departure < current.time || arrival > horizon) continue;
      if (wantsObjective(o, "cheapest") && current.legs.some(leg => leg.mode === edge.leg.mode
        && leg.fromId === edge.leg.fromId && leg.toId === edge.leg.toId && leg.service === edge.leg.service
        && +leg.departure! === +edge.leg.departure! && +leg.arrival! === +edge.leg.arrival!)) continue;
      const ride = edge.leg.mode === "transit";
      const boarding = ride ? boardingCheck(current.legs, edge.leg, current.time, o.boardingMinutes, network.stops.get(current.stop)) : null;
      const ready = boarding?.readyAt ?? current.time;
      if (departure < ready) continue;
      const walking = ride ? (boarding?.transferLeg ? (+boarding.transferLeg.arrival! - +boarding.transferLeg.departure!) / 60_000 : 0) : (+arrivalTime(edge.leg)! - +departureTime(edge.leg)!) / 60_000;
      const boardedLeg = ride ? { ...edge.leg, bicycleOnBoard: hasOriginBicycle(o), bicycleWithTraveller: hasOriginBicycle(o) }
        : { ...edge.leg, bicycleWithTraveller: hasOriginBicycle(o) };
      add({ ...current, stop: edge.to, time: arrival,
        walk: current.walk + walking,
        accessActive: current.accessActive + (current.boardings === 0 ? walking : 0),
        egressWalk: ride ? 0 : current.egressWalk + walking,
        boardings: current.boardings + Number(ride), needsTransit: ride ? false : current.needsTransit,
        legs: [...current.legs, ...(boarding?.transferLeg ? [{ ...boarding.transferLeg, bicycleWithTraveller: hasOriginBicycle(o) }] : []), boardedLeg], alive: true });
    }
    if (!hasOriginBicycle(o) || current.middle >= transferLimit || current.needsTransit || !current.boardings || current.boardings >= o.maxBoardings) continue;
    const from = network.stops.get(current.stop)!;
    let neighbors = cycling.get(from.id);
    if (!neighbors) {
      neighbors = boardingStops.filter(s => s.id !== from.id).flatMap(stop => cyclingChoices(network, from, stop, o.cyclingPace).map(link => ({ stop, ...link })))
        .filter(n => n.minutes > 0 && cyclingFits(n.route, o.maxIntermediateMinutes, walkingLimit(o), n.minutes));
      cycling.set(from.id, neighbors);
    }
    for (const { stop, minutes, route } of neighbors) {
      const arrival = current.time + minutes * 60_000;
      const leg: TransitLeg = { mode: "bike", bicycleWithTraveller: true, from: from.name, to: stop.name,
        departure: new Date(current.time), arrival: new Date(arrival), departurePlatform: null, arrivalPlatform: null,
        service: "Cycle between stops", serviceName: null, direction: null,
        fromId: from.id, toId: stop.id, fromPoint: from, toPoint: stop, cyclingRoute: route, geometry: route?.points };
      add({ ...current, stop: stop.id, time: arrival, bike: current.bike + cyclingEffort(route, minutes).bike, walk: current.walk + cyclingEffort(route, minutes).walk,
        climb: addClimb(current.climb, routeClimb(route, minutes, o.hills?.maxUphillPercent)),
        middle: current.middle + 1, needsTransit: true, legs: [...current.legs, leg], alive: true });
    }
  }
  const reachable = [...labels.values()].flat().filter(l => l.alive);
  const journeys: Journey[] = [];
  for (const label of reachable) {
    if (!label.boardings || label.needsTransit) continue;
    for (const egress of endpointChoices(network.stops.get(label.stop)!, destination, network, "egress", o)) {
    const egressMinutes = endpointMinutes(egress);
    if (!endpointFits(egress, o, "egress") || !cyclingDurationFits(label.bike + egress.bikeMinutes, o) ||
      label.time + egressMinutes * 60_000 > horizon) continue;
    const departure = departureTime(label.legs.find(l => !l.bicycleAction)!)!, arrival = new Date(label.time);
    const journey: Journey = { id: JSON.stringify([label.access.id, cyclingPathKey(label.access.cyclingRoute), ...label.legs.map(l =>
      [l.mode, l.fromId, l.toId, l.serviceName, l.service, l.operator, l.category, l.departure!.getTime(), l.arrival!.getTime(), cyclingPathKey(l.cyclingRoute), l.bicycleOnBoard]), egress.id, cyclingPathKey(egress.cyclingRoute)]),
      startTime: new Date(label.startedAt), originStation: label.access, destinationStation: egress, departure, arrival,
      trainMinutes: (arrival.getTime() - departure.getTime()) / 60_000,
      waitMinutes: (departure.getTime() - label.startedAt) / 60_000 - endpointMinutes(label.access),
      totalMinutes: (label.time - label.startedAt) / 60_000 + egressMinutes,
      changes: label.boardings - 1, services: [...new Set(label.legs.filter(l => l.mode === "transit").map(l => l.service))],
      transitLegs: label.legs };
    // Explicit endpoint legs keep walking visible in metrics, fares, map,
    // editing and arrival timing, using the same representation as waypoints.
    if ((label.access.walkMinutes ?? 0) > 0 || (egress.walkMinutes ?? 0) > 0) {
      const endpointLeg = (station: Station, from: Place | Stop, to: Place | Stop, time: number): TransitLeg[] => {
        if (!endpointMinutes(station)) return [];
        if (station.walkingRoute) return [{ ...walkingLeg(station.walkingRoute, time, from, to), bicycleWithTraveller: hasOriginBicycle(o) }];
        return [{ mode: "bike", bicycleWithTraveller: hasOriginBicycle(o), from: "label" in from ? from.label : from.name, to: "label" in to ? to.label : to.name,
          fromPoint: from, toPoint: to, departure: new Date(time), arrival: new Date(time + endpointMinutes(station) * 60_000),
          departurePlatform: null, arrivalPlatform: null, service: "Cycle", serviceName: null, direction: null,
          cyclingRoute: station.cyclingRoute, geometry: station.cyclingRoute?.points }];
      };
      journey.transitLegs = [...endpointLeg(label.access, origin, label.access, label.startedAt), ...label.legs,
        ...endpointLeg(egress, egress, destination, label.time)];
      journey.originStation = { ...label.access, bikeMinutes: 0, walkMinutes: 0, distanceKm: 0, cyclingRoute: undefined, walkingRoute: undefined };
      journey.destinationStation = { ...egress, bikeMinutes: 0, walkMinutes: 0, distanceKm: 0, cyclingRoute: undefined, walkingRoute: undefined };
      journey.arrival = new Date(label.time + egressMinutes * 60_000);
      journey.legsIncludeEndpoints = true;
    }
    journeys.push(journey);
    }
  }
  return { journeys, reachable, explored, retained: reachable.length, limited };
}

export function compareModels(network: Network, origin: Place, destination: Place, start: Date, o: Options, labelLimit = 50_000) {
  const baseline = solve(network, origin, destination, start, o, "baseline", labelLimit);
  const extended = solve(network, origin, destination, start, o, "extended", labelLimit);
  const one = cyclingTransferLimit(o, "extended") > 1
    ? solve(network, origin, destination, start, { ...o, maxCyclingTransfers: 1 }, "extended", labelLimit) : null;
  // Preserve 0/1-transfer alternatives if the larger search reaches its cap.
  extended.journeys = [...new Map([...baseline.journeys, ...one?.journeys ?? [], ...extended.journeys].map(j => [j.id, j])).values()];
  extended.limited ||= one?.limited ?? false;
  return { baseline, extended };
}
