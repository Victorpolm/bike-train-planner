import { bicycleContinuityIssue } from "./bicycleContinuity.ts";
import type { Options } from "./model.ts";
import type { NavigationInput } from "./navigation.ts";
import { withoutWalkingLimit } from "./walking.ts";

/** New UI searches use actual bicycle custody, without a separate riding-phase
 * restriction. Numeric remaining budgets and exact pickup locations survive. */
export function automaticCyclingOptions(options: Options): Options {
  return { ...withoutWalkingLimit(options), cyclingPosition: "anywhere", cyclingFinished: false };
}

/** Check the original record before dropping legacy policy fields: those fields
 * can identify an older snapshot whose bicycle location was never declared.
 * Normalize before replanning so the old phase cannot spend boarding budget or
 * reject a remaining cycling minimum. The saved trip and its stages stay intact. */
export function automaticCyclingTrip<T extends NavigationInput>(trip: T): T {
  const issue = bicycleContinuityIssue(trip);
  if (issue) throw new Error(issue);
  return { ...trip, options: automaticCyclingOptions(trip.options) };
}
