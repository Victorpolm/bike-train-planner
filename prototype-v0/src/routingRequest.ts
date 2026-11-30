import { compareModels, cyclingTransferLimit, journeyLegAllowed, solve, type Network, type Options, type Solution } from "./model.ts";
import type { Place } from "./routing.ts";
import { solveWaypoints } from "./waypoints.ts";
import { walkingJourney } from "./walkingJourney.ts";

/** Data only: this request crosses the browser Worker boundary. */
export type RoutingRequest = {
  network: Network; origin: Place; destination: Place; start: Date;
  options: Options; waypoints?: Place[]; extended: boolean;
  /** Acquisition-frontier query: preserve the raw solver result without merging
   * models or adding a separate walking candidate. */
  analysis?: { mode: "baseline" | "extended"; forceWaypoints?: boolean };
};
export type ScopedSolutions = { baseline: Solution; extended: Solution | null };
export type RoutingResults = { possible: ScopedSolutions; confirmed: ScopedSolutions; allTransit: ScopedSolutions };
export type RoutingCalculation = { results: RoutingResults; solverCalls: number };

/** Shared by the synchronous fallback and browser Worker. Keep the exact scoped
 * search contract here, rather than deriving confirmed paths by post-filtering. */
export function solveRoutingRequest(request: RoutingRequest): RoutingCalculation {
  const { network, origin, destination, start, options, waypoints, extended } = request;
  let solverCalls = 0;
  const run = (scopedOptions: Options): ScopedSolutions => {
    if (request.analysis) {
      solverCalls++;
      return { baseline: request.analysis.forceWaypoints || waypoints?.length
        ? solveWaypoints(network, [origin, ...waypoints ?? [], destination], start, scopedOptions, request.analysis.mode)
        : solve(network, origin, destination, start, scopedOptions, request.analysis.mode), extended: null };
    }
    solverCalls += extended ? 2 + Number(cyclingTransferLimit(scopedOptions, "extended") > 1) : 1;
    if (waypoints?.length) {
      const points = [origin, ...waypoints, destination];
      const baseline = solveWaypoints(network, points, start, scopedOptions, "baseline");
      const expanded = extended ? solveWaypoints(network, points, start, scopedOptions, "extended") : null;
      if (expanded) {
        const one = cyclingTransferLimit(scopedOptions, "extended") > 1
          ? solveWaypoints(network, points, start, { ...scopedOptions, maxCyclingTransfers: 1 }, "extended") : null;
        expanded.journeys = [...new Map([...baseline.journeys, ...one?.journeys ?? [], ...expanded.journeys].map(j => [j.id, j])).values()];
        expanded.limited ||= one?.limited ?? false;
      }
      return { baseline, extended: expanded };
    }
    return extended ? compareModels(network, origin, destination, start, scopedOptions)
      : { baseline: solve(network, origin, destination, start, scopedOptions, "baseline"), extended: null };
  };
  const withWalking = (scopedOptions: Options): ScopedSolutions => {
    const result = run(scopedOptions);
    if (request.analysis) return result;
    const walking = walkingJourney(network, [origin, ...waypoints ?? [], destination], start, scopedOptions);
    if (walking) {
      result.baseline = { ...result.baseline, journeys: [walking, ...result.baseline.journeys] };
      if (result.extended) result.extended = { ...result.extended, journeys: [walking, ...result.extended.journeys] };
    }
    return result;
  };
  const equivalent = new Map<string, ScopedSolutions>();
  const scoped = (bicycleScope: Options["bicycleScope"]) => {
    const scopedOptions = { ...options, bicycleScope };
    if (request.analysis) return withWalking(scopedOptions);
    const signature = [...network.edges.values()].map(edge => journeyLegAllowed(edge.leg, scopedOptions, true) ? "1" : "0").join("");
    let result = equivalent.get(signature);
    if (!result) { result = withWalking(scopedOptions); equivalent.set(signature, result); }
    return result;
  };
  return { results: { possible: scoped("allow-uncertain"), confirmed: scoped("confirmed"), allTransit: scoped("all-transit") }, solverCalls };
}
