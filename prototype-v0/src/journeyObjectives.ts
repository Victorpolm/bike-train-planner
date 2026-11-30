import { priceAmount } from "./priced.ts";
import { carriageForLeg } from "./bicycleCarriage.ts";
import { fareSummary, type FareProfile } from "./fares.ts";
import { fareQuery, type OnlineFare } from "./onlineFare.ts";
import { cyclingEffort, type CyclingRoute } from "./cycling.ts";
import { embeddedRailMetres, railCrossings, rainExposure, roadCrossings, routeDiscomfort, routeStress, stressEvidence, unclassifiedCrossings } from "./cyclingStress.ts";
import { signedCyclingStretch } from "./signedCycling.ts";
import { bicycleOnTransitLeg } from "./bicycleAvailability.ts";
import type { RoutePreference } from "./cyclingPreferences.ts";
import { journeyAllowance } from "./journeyAllowance.ts";
import type { Journey, TransitLeg } from "./routing.ts";

export const JOURNEY_OBJECTIVES = ["fastest", "fewer-boardings", "less-traffic", "less-effort", "fewer-reservations", "cheapest"] as const;
export type JourneyObjective = typeof JOURNEY_OBJECTIVES[number] | "least-cycling";
const DEFAULT_OBJECTIVES: readonly JourneyObjective[] = ["fastest", "fewer-boardings", "less-effort"];
export const objectiveLabels: Record<JourneyObjective, string> = {
  fastest: "Earliest arrival / latest departure", "fewer-boardings": "Fewer boardings",
  "least-cycling": "Less effort", "less-effort": "Less effort", "less-traffic": "Relaxed cycling",
  "fewer-reservations": "Fewer mandatory bicycle reservations", cheapest: "Lowest checked flexible price",
};
export const BOARDING_COMPROMISE = { minutesPerBoarding: 30, maxTimeFactor: 1.25 } as const;
export type ObjectiveOptions = { objectives?: readonly JourneyObjective[]; takeBikeOnTransit?: boolean; fareProfile?: FareProfile;
  cyclingRoutePreference?: RoutePreference; followSignedRoutes?: boolean; rainMode?: boolean; hills?: { mode: string } };
// Saved old searches migrate at the boundary; the old criterion is no longer offered.
export const requestedObjectives = (options: ObjectiveOptions) => [...new Set((options.objectives ?? DEFAULT_OBJECTIVES)
  .map(value => value === "least-cycling" ? "less-effort" as const : value))];
export const wantsObjective = (options: ObjectiveOptions, objective: JourneyObjective) => requestedObjectives(options)
  .includes(objective === "least-cycling" ? "less-effort" : objective);
export const boardingAllowance = journeyAllowance;

export function reservationMetrics(legs: TransitLeg[], takeBikeOnTransit = true, profile?: FareProfile) {
  const rules = legs.filter(l => bicycleOnTransitLeg(l, takeBikeOnTransit)).map(leg => carriageForLeg(leg, profile));
  return { required: rules.filter(r => r.bikeReservation === "required").length,
    unknown: rules.filter(r => r.bikeReservation === "unknown").length,
    prohibited: rules.filter(r => r.permission === "prohibited").length };
}

// Keep the original weighted stress for inspection, but optimize additive
// uncomfortable riding. Extra comfortable distance cannot dilute this value.
export type TrafficMetric = { exposure: number; discomfort: number; metres: number; unknown: number;
  roadCrossings: number; railCrossings: number; unclassifiedCrossings: number; embeddedRailM: number;
  missingSpeedM: number; missingSurfaceM: number; unknownRailNodes: number };
const emptyTraffic = (): TrafficMetric => ({ exposure: 0, discomfort: 0, metres: 0, unknown: 0,
  roadCrossings: 0, railCrossings: 0, unclassifiedCrossings: 0, embeddedRailM: 0,
  missingSpeedM: 0, missingSurfaceM: 0, unknownRailNodes: 0 });
const trafficRouteCache = new WeakMap<CyclingRoute, Map<number, TrafficMetric>>();
export function routeTraffic(route: CyclingRoute | undefined, minutes = 0, rainMode = false): TrafficMetric {
  if (!route) return { ...emptyTraffic(), unknown: minutes > 0 ? 1 : 0 };
  let cached = trafficRouteCache.get(route);
  const key = Number(rainMode) * 2 + Number(minutes > 0), previous = cached?.get(key);
  if (previous) return previous;
  let metres = 0, covered = 0, unknown = 0;
  for (const section of route.sections) {
    const length = Math.max(0, section.endM - section.startM), highway = section.tags.highway ?? "";
    const mapped = section.infrastructure !== "Unknown"
      || /^(cycleway|path|footway|pedestrian|bridleway|steps|living_street|residential|service|track|unclassified|tertiary|secondary|primary|trunk)(?:_link)?$/.test(highway);
    covered += length;
    if (!section.mode || section.mode === "cycle") metres += length;
    if (!mapped) unknown += length || 1;
  }
  unknown += Math.max(0, route.distanceKm * 1000 - covered - 1);
  if (minutes > 0 && !covered) unknown = Math.max(1, unknown);
  const stress = routeStress(route);
  const discomfort = routeDiscomfort(route, rainMode);
  const result = { exposure: Number.isFinite(stress) ? stress : 0, discomfort: Number.isFinite(discomfort) ? discomfort : 0,
    metres, unknown: unknown || (!Number.isFinite(stress) ? 1 : 0), roadCrossings: roadCrossings(route),
    railCrossings: railCrossings(route), unclassifiedCrossings: unclassifiedCrossings(route),
    embeddedRailM: embeddedRailMetres(route), ...stressEvidence(route) };
  if (!cached) { cached = new Map(); trafficRouteCache.set(route, cached); }
  cached.set(key, result);
  return result;
}
type ActiveEndpoint = { route?: CyclingRoute; minutes: number; walkingMinutes?: number };
const legMinutes = (leg: TransitLeg) => leg.departure && leg.arrival ? Math.max(0, (+leg.arrival - +leg.departure) / 60_000) : 0;
function trafficMetrics(legs: TransitLeg[], endpoints: ActiveEndpoint[] = [], rainMode = false): TrafficMetric {
  const parts = [...endpoints, ...legs.filter(l => l.mode === "bike").map(l => ({ route: l.cyclingRoute,
    minutes: l.departure && l.arrival ? legMinutes(l) : 1 }))];
  return parts.reduce((total, part) => {
    const m = routeTraffic(part.route, part.route ? part.minutes : Math.max(0, part.minutes - ("walkingMinutes" in part ? part.walkingMinutes ?? 0 : 0)), rainMode);
    return { exposure: total.exposure + m.exposure, discomfort: total.discomfort + m.discomfort,
      metres: total.metres + m.metres, unknown: total.unknown + m.unknown,
      roadCrossings: total.roadCrossings + m.roadCrossings, railCrossings: total.railCrossings + m.railCrossings,
      unclassifiedCrossings: total.unclassifiedCrossings + m.unclassifiedCrossings, embeddedRailM: total.embeddedRailM + m.embeddedRailM,
      missingSpeedM: total.missingSpeedM + m.missingSpeedM, missingSurfaceM: total.missingSurfaceM + m.missingSurfaceM,
      unknownRailNodes: total.unknownRailNodes + m.unknownRailNodes };
  }, emptyTraffic());
}
const journeyEndpoints = (journey: Journey): ActiveEndpoint[] => journey.legsIncludeEndpoints ? [] : [
  { route: journey.originStation.cyclingRoute, minutes: journey.originStation.bikeMinutes + (journey.originStation.walkMinutes ?? 0), walkingMinutes: journey.originStation.walkMinutes },
  { route: journey.destinationStation.cyclingRoute, minutes: journey.destinationStation.bikeMinutes + (journey.destinationStation.walkMinutes ?? 0), walkingMinutes: journey.destinationStation.walkMinutes },
];
export const journeyTraffic = (journey: Journey, rainMode = false) => trafficMetrics(journey.transitLegs, journeyEndpoints(journey), rainMode);
/** Compatibility name for existing consumers; the ranking is no longer a ratio. */
export const trafficIntensity = (metric: TrafficMetric) => metric.unknown || metric.unknownRailNodes || metric.metres <= 0 ? Infinity : metric.discomfort;

export type CyclingPolicyMetric = { turns: number; unknownTurns: number; rainSusceptibleM: number; rainUnknownM: number;
  unsignedM: number; missingRoute: number; metres: number };
const cyclingPolicyRouteCache = new WeakMap<CyclingRoute, Omit<CyclingPolicyMetric, "missingRoute">>();
function cyclingPolicyMetrics(legs: TransitLeg[], endpoints: ActiveEndpoint[] = []): CyclingPolicyMetric {
  const parts = [...endpoints, ...legs.filter(leg => leg.mode === "bike").map(leg => ({ route: leg.cyclingRoute, minutes: legMinutes(leg) }))];
  const result: CyclingPolicyMetric = { turns: 0, unknownTurns: 0, rainSusceptibleM: 0, rainUnknownM: 0,
    unsignedM: 0, missingRoute: 0, metres: 0 };
  for (const part of parts) {
    const route = part.route;
    if (!route) { if (part.minutes > ("walkingMinutes" in part ? part.walkingMinutes ?? 0 : 0)) result.missingRoute++; continue; }
    if (!route.distanceKm) continue;
    let value = cyclingPolicyRouteCache.get(route);
    if (!value) {
      const rain = rainExposure(route);
      value = { unknownTurns: Number(route.turnCount === undefined), turns: route.turnCount ?? 0,
        rainSusceptibleM: rain.susceptible, rainUnknownM: rain.unknown,
        unsignedM: signedCyclingStretch(route).outsideM, metres: route.distanceKm * 1000 };
      cyclingPolicyRouteCache.set(route, value);
    }
    result.unknownTurns += value.unknownTurns; result.turns += value.turns;
    result.rainSusceptibleM += value.rainSusceptibleM; result.rainUnknownM += value.rainUnknownM;
    result.unsignedM += value.unsignedM; result.metres += value.metres;
  }
  return result;
}
export const journeyCyclingPolicy = (journey: Journey) => cyclingPolicyMetrics(journey.transitLegs, journeyEndpoints(journey));
export const hasCyclingRefinement = (options: ObjectiveOptions & { hills?: { mode: string } }) =>
  options.cyclingRoutePreference === "simplest" || options.cyclingRoutePreference === "lower-stress"
    || !!options.rainMode || !!options.followSignedRoutes || options.hills?.mode === "gentler";

export type EffortMetric = { score: number; riding: number; walking: number; carrying: number; ascent: number; unknown: number };
function routeEffort(route: CyclingRoute | undefined, minutes: number, walkingMinutes = 0): EffortMetric {
  const duration = cyclingEffort(route, minutes);
  const riding = route ? duration.bike : Math.max(0, minutes - walkingMinutes);
  const walking = route ? duration.walk : walkingMinutes;
  const carrying = Math.max(0, route?.carryingSeconds ?? 0) / 60;
  const unknown = riding > 0 && (!route || route.distanceKm > 0
    && (route.ascentM === null || route.elevationCoverage < .999 || route.elevation.length < 2)) ? 1 : 0;
  // Pace already models climbing and electric assistance. Do not charge ascent
  // twice. These relative handling weights are a pilot preference, not calories.
  return { score: riding + 2 * walking + 2 * carrying, riding, walking, carrying,
    ascent: route?.ascentM ?? 0, unknown };
}
function effortMetrics(legs: TransitLeg[], endpoints: ActiveEndpoint[] = []): EffortMetric {
  const parts = endpoints.map(p => routeEffort(p.route, p.minutes, p.walkingMinutes));
  for (const leg of legs) {
    if (leg.mode === "bike") parts.push(routeEffort(leg.cyclingRoute, legMinutes(leg)));
    else if (leg.mode === "walk") parts.push(routeEffort(undefined, legMinutes(leg), legMinutes(leg)));
  }
  return parts.reduce((a, b) => ({ score: a.score + b.score, riding: a.riding + b.riding,
    walking: a.walking + b.walking, carrying: a.carrying + b.carrying,
    ascent: a.ascent + b.ascent, unknown: a.unknown + b.unknown }),
  { score: 0, riding: 0, walking: 0, carrying: 0, ascent: 0, unknown: 0 });
}
export const journeyEffort = (journey: Journey) => effortMetrics(journey.transitLegs, journeyEndpoints(journey));

// Selected resources must survive prefix dominance before terminal selection.
export function objectiveResources(legs: TransitLeg[], options: ObjectiveOptions, endpoints: ActiveEndpoint[] = []) {
  const values: number[] = [];
  if (wantsObjective(options, "less-traffic") || hasCyclingRefinement(options)) {
    // A valid riding result must survive a zero-riding prefix when the eventual
    // category requires riding; this binary resource is extension-safe.
    values.push(Number(trafficMetrics(legs, endpoints, options.rainMode).metres <= 0));
    // Final comfort/refinement comparisons use path length after time and
    // active travel. Retain it through prefix pruning too: rounded equal-time
    // calm paths must not keep a longer first-inserted candidate by accident.
    values.push(cyclingPolicyMetrics(legs, endpoints).metres);
  }
  if (wantsObjective(options, "fewer-reservations")) {
    const r = reservationMetrics(legs, options.takeBikeOnTransit !== false, options.fareProfile);
    values.push(r.required, r.unknown, r.prohibited);
  }
  if (wantsObjective(options, "less-traffic") || options.cyclingRoutePreference === "lower-stress") {
    const t = trafficMetrics(legs, endpoints, options.rainMode);
    values.push(t.discomfort, t.unknown, t.missingSpeedM, t.missingSurfaceM, t.unknownRailNodes);
  }
  if (wantsObjective(options, "less-effort")) {
    const e = effortMetrics(legs, endpoints); values.push(e.score, e.unknown);
  }
  if (options.cyclingRoutePreference === "simplest" || options.rainMode || options.followSignedRoutes) {
    const p = cyclingPolicyMetrics(legs, endpoints);
    values.push(p.missingRoute);
    if (options.cyclingRoutePreference === "simplest") values.push(p.unknownTurns, p.turns);
    if (options.rainMode) values.push(p.rainSusceptibleM + p.rainUnknownM, p.rainUnknownM);
    if (options.followSignedRoutes) values.push(p.unsignedM);
  }
  return values;
}
export function farePathKey(legs: TransitLeg[], options: ObjectiveOptions) {
  if (!wantsObjective(options, "cheapest")) return "";
  // Fares are non-additive and fetched later. Do not let an unpriced service
  // sequence erase a slower sequence which could have a lower complete fare.
  const first = legs.findIndex(l => l.mode === "transit");
  return first < 0 ? "" : JSON.stringify(legs.slice(first).map(l => [l.mode, l.fromId, l.toId,
    l.serviceName, l.service, l.operator, l.category, l.bicycleOnBoard, l.departure?.toISOString(), l.arrival?.toISOString()]));
}

export type ObjectiveFareContext = { profile: FareProfile; quotes: ReadonlyMap<string, OnlineFare> };
export function objectiveFareKey(journey: Journey, profile: FareProfile, takeBikeOnTransit = true) {
  const query = fareQuery(journey.transitLegs, profile, takeBikeOnTransit);
  return query ? JSON.stringify(query) : "";
}
export function checkedJourneyPrice(journey: Journey, options: ObjectiveOptions, context?: ObjectiveFareContext) {
  if (!context) return null;
  const key = objectiveFareKey(journey, context.profile, options.takeBikeOnTransit !== false);
  const price = fareSummary(journey.transitLegs, context.profile, context.quotes.get(key), options.takeBikeOnTransit !== false).flexibleTotalPrice;
  // A cheaper train-bound display offer must not erase a usable flexible
  // baseline from the existing flexible-price journey comparison.
  return price.known && price.offer.flexibility === "flexible" ? priceAmount(price) : null;
}
