import { cyclingEffort, samePlace } from "./cycling.ts";
import { endpointCyclingLimit, endpointIsWalking, metrics, solve, type ModelMode, type Network, type Options } from "./model.ts";
import type { Journey, Place } from "./routing.ts";
import { solveWaypoints } from "./waypoints.ts";
import { walkingLimit } from "./walking.ts";

export type EmptyReason = { code: string; title: string; detail: string };
export type EmptyInput = {
  network: Network; origin: Place; destination: Place; start: Date; options: Options; mode: ModelMode;
  waypoints?: Place[]; incomplete?: boolean; failures?: readonly string[];
  passengerJourneys?: readonly Journey[];
};
const transit = (j: Journey) => j.transitLegs.some(l => l.mode === "transit");
const minute = (n: number) => Math.ceil(n - 1e-9);

/** Local endpoint evidence is useful even when timetable acquisition never started.
 * It describes checked paths only, never all possible paths around a pin. */
export function endpointLimitReasons(input: Pick<EmptyInput, "network" | "origin" | "destination" | "options" | "waypoints">): EmptyReason[] {
  if (input.waypoints?.length) return [];
  const { network, options: o } = input, walkingCap = walkingLimit(o);
  const reasons: EmptyReason[] = [];
  for (const [direction, point, label] of [["access", input.origin, "starting point"], ["egress", input.destination, "destination"]] as const) {
    const matches = (r: { from: object; to: object }) => samePlace((direction === "access" ? r.from : r.to) as Place, point)
      && !!((direction === "access" ? r.to : r.from) as { id?: string; stopId?: string }).id;
    const efforts = endpointIsWalking(o, direction)
      ? [...network.walking?.values() ?? []].filter(r => r && matches(r)).map(r => ({ bike: 0, walk: r!.minutes }))
      : [...network.cycling?.values() ?? []].filter(r => r && !r.blocked && matches(r)).map(r => cyclingEffort(r));
    const checked = efforts.filter(e => Number.isFinite(e.bike) && Number.isFinite(e.walk));
    if (!checked.length || checked.some(e => e.bike <= endpointCyclingLimit(o, direction) && e.walk <= walkingCap)) continue;
    const bike = checked.every(e => e.bike > endpointCyclingLimit(o, direction));
    const walk = checked.every(e => e.walk > walkingCap);
    const unlimited = o.maxWalkingMinutes === "unlimited";
    const walkingDetail = walk ? `They need at least ${minute(Math.min(...checked.map(e => e.walk)))} min walking/pushing; ${unlimited
      ? `this exceeds the ${o.horizonMinutes}-minute journey time window` : `your limit is ${walkingCap} min`}. ` : "";
    reasons.push({ code: `endpoint-${direction}`, title: `No checked stop connection fits near your ${label}`,
      detail: `${bike ? `The checked paths need at least ${minute(Math.min(...checked.map(e => e.bike)))} min riding; your limit here is ${endpointCyclingLimit(o, direction)} min. ` : ""}${walkingDetail}${!bike && !walk ? `Each checked path exceeds either the cycling allowance or ${unlimited ? "the journey time window" : "the walking/pushing allowance"}. ` : ""}${unlimited && !bike ? "Try a nearby stop or a different journey time." : "Increase the relevant allowance or try a nearby stop."} Other paths may be missing.` });
  }
  return reasons;
}

/** Bounded counterfactuals on acquired data. A positive witness justifies a
 * specific explanation; a failed solve cannot establish global impossibility.
 * Preserve timing, boarding, bike prohibitions, placement and ordered visits.
 * No network requests, no invented street links and no preference mutation. */
export function explainEmptyResults(input: EmptyInput): EmptyReason[] {
  const { network, origin, destination, start, options: o, mode, waypoints = [] } = input;
  const reasons: EmptyReason[] = [];
  const count = network.stops.size, walkingCap = walkingLimit(o);
  // Huge or synthetic graphs cannot justify an expensive/UI-blocking diagnosis.
  if (network.cycling && count <= 150 && network.edges.size <= 1500 && waypoints.length <= 3) {
    const run = (patch: Partial<Options>) => {
      const options = { ...o, ...patch };
      const result = waypoints.length ? solveWaypoints(network, [origin, ...waypoints, destination], start, options, mode, 2500)
        : solve(network, origin, destination, start, options, mode, 2500);
      return result.journeys.filter(transit).sort((a, b) => a.totalMinutes - b.totalMinutes)[0];
    };
    const largerCycling = o.walkingOnly ? {} : { maxBikeMinutes: 1440, maxAccessMinutes: 1440, maxEgressMinutes: 1440, maxIntermediateMinutes: 1440 };
    const bike = !o.walkingOnly && Math.min(o.maxBikeMinutes, o.maxAccessMinutes, o.maxEgressMinutes, o.maxIntermediateMinutes) < 1440 ? run(largerCycling) : undefined;
    const walk = o.maxWalkingMinutes !== "unlimited" && walkingCap < 60 ? run({ maxWalkingMinutes: 60 }) : undefined;
    const describe = (journey: Journey) => {
      const m = metrics(journey);
      const sectionWalking = [journey.originStation.walkMinutes ?? 0, journey.destinationStation.walkMinutes ?? 0,
        ...journey.transitLegs.map(l => l.mode === "bike" ? cyclingEffort(l.cyclingRoute, l.departure && l.arrival ? (+l.arrival - +l.departure) / 60000 : 0).walk
          : l.mode === "walk" ? l.walkingRoute?.minutes ?? 0 : 0)];
      return `One checked option needs about ${minute(m.bike)} min riding in total and up to ${minute(Math.max(...sectionWalking))} min walking/pushing in an approach or cycling section. ${o.maxWalkingMinutes === "unlimited"
        ? `Your cycling limit is ${o.maxBikeMinutes} min in total. There is no separate walking/pushing cap; the journey time window still applies.`
        : `Your limits are ${o.maxBikeMinutes} min cycling in total and ${walkingCap} min walking/pushing per section; cycling sections also have their own limits.`}`;
    };
    if (bike) reasons.push({ code: "cycling-limit", title: "The cycling allowance excludes a checked journey",
      detail: `${describe(bike)} Increase the cycling allowance to include it.` });
    if (walk) reasons.push({ code: "walking-limit", title: "The walking/pushing allowance excludes a checked journey",
      detail: `${describe(walk)} Plan again to search without a separate walking allowance.` });
    if (!bike && !walk && !o.walkingOnly && o.maxWalkingMinutes !== "unlimited" && walkingCap < 60) {
      const both = run({ ...largerCycling, maxWalkingMinutes: 60 });
      if (both) reasons.push({ code: "combined-limits", title: "A checked option needs more cycling and walking/pushing time",
        detail: `${describe(both)} Increasing only one allowance did not produce a journey in this check.` });
    }
    if (!reasons.length && (o.minBikeMinutes ?? 0) > 0) {
      const shorter = run({ minBikeMinutes: 0 });
      if (shorter) reasons.push({ code: "cycling-minimum", title: "The minimum cycling time excludes a checked journey",
        detail: `A checked option uses about ${minute(metrics(shorter).bike)} min riding, below your ${o.minBikeMinutes} min minimum. Lower the minimum cycling time to include it.` });
    }
  }
  if (!reasons.length) reasons.push(...endpointLimitReasons(input));
  if (!reasons.length && o.takeBikeOnTransit !== false && input.passengerJourneys?.some(transit)) reasons.push({
    code: "bicycle-rules", title: "The bicycle-access filter excludes the checked transit options",
    detail: "Passenger routes were found, but they do not meet your bicycle-access choice. A bicycle prohibition remains a prohibition; missing carriage information remains uncertain.",
  });
  if (input.incomplete || input.failures?.includes("limit")) reasons.push({ code: "incomplete", title: "The search was incomplete",
    detail: "The time or search limit was reached before every check finished. Other journeys may be missing. Try the search again." });
  if (input.failures?.includes("service")) reasons.push({ code: "service", title: "Some route data could not be checked",
    detail: "A routing or timetable service did not complete its checks. This does not establish that no path or transit connection exists. Try again." });
  if (input.failures?.some(k => k === "off-network" || k === "no-route")) reasons.push({ code: "paths", title: "Some paths to or from stops could not be verified",
    detail: "No complete walking-and-cycling connection was verified in the bounded search. A nearby mapped entrance or a different cycling access point may work." });
  if (!reasons.length) reasons.push({ code: "unknown", title: "No journey matched all your settings in the checked data",
    detail: "A single cause could not be established. The departure/arrival time, available connections, boarding limit and bicycle rules can all affect the result. Try another time or nearby stops." });
  return reasons;
}
