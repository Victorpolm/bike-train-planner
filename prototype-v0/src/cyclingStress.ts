import type { CycleSection, CyclingRoute } from "./cycling.ts";
import { postedSpeedBand } from "./cycling.ts";

type Tags = Record<string, string>;
const allowed = (value?: string) => ["yes", "designated", "permissive", "official"].includes(value ?? "");
const pathWay = (tags: Tags) => /^(cycleway|path|footway|pedestrian|bridleway|track)$/.test(tags.highway ?? "");
const gradeSeparated = (tags: Tags) => [tags.bridge, tags.tunnel].some(v => !!v && v !== "no");
const crossingWay = (tags: Tags) => !gradeSeparated(tags) && (tags.cycleway === "crossing" || tags.footway === "crossing");
const railCrossingNode = (tags: Tags) => /^(crossing|level_crossing|tram_crossing|tram_level_crossing)$/.test(tags.railway ?? "");
const natureContext = (tags: Tags) => [tags.estimated_forest_class, tags.estimated_river_class].some(v => /^[4-6]$/.test(v ?? ""));
// Parsed/enriched route objects are immutable snapshots. Reuse their metric
// summaries rather than rescanning section arrays for every search label.
const crossingCache = new WeakMap<CyclingRoute, { road: number; rail: number; unclassified: number }>();
const embeddedRailCache = new WeakMap<CyclingRoute, number>();
const rainCache = new WeakMap<CyclingRoute, { susceptible: number; unknown: number }>();
const evidenceCache = new WeakMap<CyclingRoute, { missingSpeedM: number; missingSurfaceM: number; unknownRailNodes: number }>();
const stressCache = new WeakMap<CyclingRoute, Map<boolean, number>>();
const discomfortCache = new WeakMap<CyclingRoute, Map<boolean, number>>();

function motorExcluded(tags: Tags) {
  const motorClasses = ["motorcar", "hgv", "motorcycle", "agricultural", "forestry", "bus", "psv", "taxi", "goods", "mofa", "moped"];
  const accessClasses = ["access", "vehicle", "motor_vehicle", "foot", "bicycle", ...motorClasses];
  if (Object.keys(tags).some(k => k.endsWith(":conditional") && accessClasses.includes(k.split(":")[0]))) return false;
  if (motorClasses.some(k => tags[k] && tags[k] !== "no")) return false;
  for (const key of ["motor_vehicle", "vehicle", "access"]) {
    if (tags[key]) return tags[key] === "no";
  }
  return ["cycleway", "footway", "pedestrian"].includes(tags.highway);
}

function possibleOpposingLaneTurn(before: CycleSection, after: CycleSection) {
  const a = before.tags, b = after.tags;
  const mixed = (s: CycleSection) => ["Shared with traffic", "Painted lane"].includes(s.infrastructure);
  const twoWay = (a.oneway === "no" || Number(a["lanes:forward"]) >= 1 && Number(a["lanes:backward"]) >= 1)
    && !["yes", "-1", "1"].includes(a.oneway);
  const distinctRoads = a.highway !== b.highway || !!a.name && !!b.name && a.name !== b.name
    || !!a.ref && !!b.ref && a.ref !== b.ref;
  return twoWay && distinctRoads && mixed(before) && mixed(after)
    && ![a.junction, b.junction].some(j => j === "roundabout" || j === "circular");
}

// Pilot weights, in the same relative units as the existing road-crossing cost.
// Equal event weights do not claim equal measured stress or injury probability.
const ROAD_CROSSING_COST = 120, RAIL_CROSSING_COST = 120, UNCLASSIFIED_CROSSING_COST = 120, EMBEDDED_RAIL_COST = 2;

// Count mapped traversals, independent of section subdivision. An explicit rail
// marker classifies a generic crossing-way run as rail, rather than charging the
// same traversal once as a road crossing and again as a rail crossing. Distinct
// route distances remain distinct: revisiting one location is another traversal.
function crossingCounts(route: CyclingRoute) {
  const cached = crossingCache.get(route);
  if (cached !== undefined) return cached;
  const crossingRuns: { startM: number; endM: number; rail: boolean; unclassifiedRail: boolean; gradeSeparated: boolean }[] = [];
  for (const s of route.sections) {
    if (!crossingWay(s.tags) || s.endM <= s.startM) continue;
    const last = crossingRuns.at(-1);
    if (last && Math.abs(last.endM - s.startM) < .01) last.endM = s.endM;
    else crossingRuns.push({ startM: s.startM, endM: s.endM, rail: false, unclassifiedRail: false, gradeSeparated: false });
  }
  let road = 0, rail = 0, unclassified = 0, segment = 0, run = 0;
  const seenRoad = new Set<number>(), seenRail = new Set<number>();
  const railNodeDistances = new Set((route.crossingNodes ?? []).filter(n => n.tags.railway).map(n => n.distanceM));
  for (const n of route.crossingNodes ?? []) {
    const d = n.distanceM;
    while (run < crossingRuns.length && crossingRuns[run].endM < d - .01) run++;
    const crossing = run < crossingRuns.length && crossingRuns[run].startM <= d + .01 ? crossingRuns[run] : undefined;
    // An unclassified rail node cannot become a confirmed road crossing merely
    // because the traversed path also has a generic crossing-way tag.
    if (crossing && (railCrossingNode(n.tags) || n.tags.railway === "unknown")) crossing.unclassifiedRail = true;
    while (segment < route.sections.length && route.sections[segment].endM < d - .01) segment++;
    const before = route.sections[segment];
    const after = before && Math.abs(before.endM - d) < .01 ? route.sections[segment + 1] : before;
    if (gradeSeparated(n.tags) || before && gradeSeparated(before.tags) || after && gradeSeparated(after.tags)) {
      if (crossing && (railCrossingNode(n.tags) || n.tags.railway === "unknown")) crossing.gradeSeparated = true;
      continue;
    }
    if (!before || !after || d <= 0 || d >= route.distanceKm * 1000) continue;
    if (railCrossingNode(n.tags)) {
      if (crossing) crossing.rail = true;
      else if (!seenRail.has(d)) { rail++; seenRail.add(d); }
      continue;
    }
    if (crossing || railNodeDistances.has(d) || seenRoad.has(d)) continue;
    if (n.tags.highway === "crossing" && pathWay(before.tags) && pathWay(after.tags)
      || /^[1-6]$/.test(n.tags.estimated_crossing_class ?? "") && [before, after].every(s => pathWay(s.tags) || /^(residential|living_street|service|unclassified)$/.test(s.tags.highway))
      || n.leftTurn && possibleOpposingLaneTurn(before, after)) { road++; seenRoad.add(d); }
  }
  for (const crossing of crossingRuns) {
    if (crossing.rail) rail++;
    // The crossing-way traversal remains evidenced when only its kind becomes
    // unknown. Preserve its charge without inventing a confirmed road/rail kind.
    else if (crossing.unclassifiedRail) { if (!crossing.gradeSeparated) unclassified++; }
    else road++;
  }
  const result = { road, rail, unclassified };
  crossingCache.set(route, result);
  return result;
}

export const roadCrossings = (route: CyclingRoute): number => crossingCounts(route).road;
/** Confirmed mapped rail/tram traversals; zero does not establish track absence. */
export const railCrossings = (route: CyclingRoute): number => crossingCounts(route).rail;
/** Mapped crossing-way traversals whose road/rail kind remains unresolved. */
export const unclassifiedCrossings = (route: CyclingRoute): number => crossingCounts(route).unclassified;

function exposedEmbeddedRails(section: CycleSection) {
  // On a road tagged with a side cycle track, the rail tag belongs to the
  // carriageway. A separately mapped cycle/path way can itself contain rails.
  const protectedSidepath = section.infrastructure === "Separated cycleway" && !pathWay(section.tags);
  return !protectedSidepath && /^(tram|rail|yes)$/.test(section.tags.embedded_rails ?? "");
}

/** Known exposed rail length. Neither crossing angle nor unmapped lane changes
 * can be recovered from the cycling polyline and these provider tags. */
export function embeddedRailMetres(route: CyclingRoute): number {
  const cached = embeddedRailCache.get(route);
  if (cached !== undefined) return cached;
  const result = route.sections.reduce((sum, s) => sum + (exposedEmbeddedRails(s) ? Math.max(0, s.endM - s.startM) : 0), 0);
  embeddedRailCache.set(route, result);
  return result;
}

const crossingCost = (route: CyclingRoute) => ROAD_CROSSING_COST * roadCrossings(route)
  + RAIL_CROSSING_COST * railCrossings(route) + UNCLASSIFIED_CROSSING_COST * unclassifiedCrossings(route);

/** Pilot threshold: the existing largest base cost of an explicitly motor-free path.
 * It is a preference boundary, not an empirically validated stress category. */
export const COMFORT_THRESHOLD = .45;

function rainSusceptible(section: CycleSection) {
  const surface = section.tags.surface ?? "";
  const soft = section.surface === "Earth" || /^(ground|dirt|earth|mud|clay|sand|grass)$/.test(surface);
  const unpaved = !["Asphalt", "Paved"].includes(section.surface);
  const rough = /^(bad|very_bad|horrible|very_horrible|impassable)$/.test(section.tags.smoothness ?? "");
  return soft || section.surface === "Other unpaved" || unpaved && rough;
}

/** Mapped susceptibility, not a weather forecast or a prediction of current grip.
 * Unknown metres stay separate and must not be rewarded as verified firm ground. */
export function rainExposure(route: CyclingRoute) {
  const cached = rainCache.get(route);
  if (cached) return cached;
  let susceptible = 0, unknown = 0, covered = 0;
  for (const section of route.sections) {
    const metres = Math.max(0, section.endM - section.startM);
    covered += metres;
    if (rainSusceptible(section)) susceptible += metres;
    else if (section.surface === "Unknown") unknown += metres;
  }
  unknown += Math.max(0, route.distanceKm * 1000 - covered - 1);
  const result = { susceptible, unknown };
  rainCache.set(route, result);
  return result;
}

export function stressEvidence(route: CyclingRoute) {
  const cached = evidenceCache.get(route);
  if (cached) return cached;
  let missingSpeedM = 0, missingSurfaceM = 0;
  for (const section of route.sections) {
    const metres = Math.max(0, section.endM - section.startM);
    const excluded = pathWay(section.tags) && motorExcluded(section.tags);
    const protectedPath = section.infrastructure === "Separated cycleway" && (!pathWay(section.tags) || excluded);
    const band = section.speedLimit && section.speedLimit !== "Unknown" ? section.speedLimit : postedSpeedBand(section.tags);
    if (!protectedPath && !excluded && !Number.isFinite(parseInt(band, 10))) missingSpeedM += metres;
    if (section.surface === "Unknown") missingSurfaceM += metres;
  }
  // Eligibility uncertainty uses the same interior, at-grade encounter scope
  // as rail events. Raw endpoint/overpass tags remain in crossingNodes.
  const unresolved = new Set<number>();
  let segment = 0;
  for (const node of route.crossingNodes ?? []) {
    const d = node.distanceM;
    if (node.tags.railway !== "unknown" || d <= 0 || d >= route.distanceKm * 1000 || gradeSeparated(node.tags)) continue;
    while (segment < route.sections.length && route.sections[segment].endM < d - .01) segment++;
    const before = route.sections[segment];
    const after = before && Math.abs(before.endM - d) < .01 ? route.sections[segment + 1] : before;
    if (before && after && !gradeSeparated(before.tags) && !gradeSeparated(after.tags)) unresolved.add(d);
  }
  const unknownRailNodes = unresolved.size;
  const result = { missingSpeedM, missingSurfaceM, unknownRailNodes };
  evidenceCache.set(route, result);
  return result;
}

function exposurePerMetre(section: CycleSection, rainMode = false) {
  const { tags, infrastructure } = section;
  const path = pathWay(tags);
  const excluded = path && motorExcluded(tags);
  const protectedPath = infrastructure === "Separated cycleway" && (!path || excluded);
  let exposure: number;
  if (protectedPath || excluded) {
    exposure = protectedPath ? .35 : .45;
    const rideable = section.mode === "cycle" && (tags.highway === "cycleway" || allowed(tags.bicycle))
      && (["Asphalt", "Paved", "Compacted", "Gravel"].includes(section.surface)
        || section.surface === "Earth" && /^(excellent|good|intermediate)$/.test(tags.smoothness ?? ""))
      && !/^(bad|very_bad|horrible|very_horrible|impassable)$/.test(tags.smoothness ?? "");
    if (excluded && rideable && natureContext(tags) && !(rainMode && rainSusceptible(section))) exposure = .15;
  } else {
    const band = parseInt(section.speedLimit && section.speedLimit !== "Unknown" ? section.speedLimit : postedSpeedBand(tags), 10);
    // Missing speed must not become preferable to an otherwise identical known
    // high-speed road. Retain the uncertainty separately in stressEvidence.
    const speedCost = Number.isFinite(band) ? band <= 35 ? .3 : band <= 45 ? .8 : band <= 55 ? 1.4 : band <= 75 ? 2.2 : 3.2 : 3.2;
    exposure = (infrastructure === "Painted lane" ? 1 : infrastructure === "Unknown" ? 2.5 : 1.5) + speedCost;
    if (/^(primary|secondary|trunk)/.test(tags.highway ?? "")) exposure += 2;
    if (tags.hgv === "designated") exposure += 2;
    if (/^[4-7]$/.test(tags.estimated_traffic_class ?? "")) exposure += (Number(tags.estimated_traffic_class) - 3) * .4;
  }
  if (section.mode === "push") exposure += 2;
  if (section.mode === "carry") exposure += 5;
  if (["Rock", "Other unpaved", "Unknown"].includes(section.surface)) exposure += 1;
  if (exposedEmbeddedRails(section)) exposure += EMBEDDED_RAIL_COST;
  return exposure;
}

// Relative comfort weights in equivalent metres, with one discrete cost per crossing.
export function routeStress(route: CyclingRoute, rainMode = false): number {
  let values = stressCache.get(route);
  const cached = values?.get(rainMode);
  if (cached !== undefined) return cached;
  const result = route.distanceKm > 0 && !route.sections.some(s => s.infrastructure !== "Unknown" || s.tags.highway || s.speedLimit !== "Unknown") ? Infinity
    : route.sections.reduce((sum, s) => sum + Math.max(0, s.endM - s.startM) * exposurePerMetre(s, rainMode), crossingCost(route));
  if (!values) { values = new Map(); stressCache.set(route, values); }
  values.set(rainMode, result);
  return result;
}

/** Additive uncomfortable-riding amount. Apply the positive part per section:
 * subtracting a threshold after summing would let extra quiet distance dilute it. */
export function routeDiscomfort(route: CyclingRoute, rainMode = false): number {
  let values = discomfortCache.get(route);
  const cached = values?.get(rainMode);
  if (cached !== undefined) return cached;
  const result = !Number.isFinite(routeStress(route, rainMode)) ? Infinity
    : route.sections.reduce((sum, section) => sum + Math.max(0, section.endM - section.startM)
      * Math.max(0, exposurePerMetre(section, rainMode) - COMFORT_THRESHOLD), crossingCost(route));
  if (!values) { values = new Map(); discomfortCache.set(route, values); }
  values.set(rainMode, result);
  return result;
}
