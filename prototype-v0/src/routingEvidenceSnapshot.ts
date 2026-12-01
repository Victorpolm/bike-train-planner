import { journeyLegAllowed, type Network, type Options, type Solution } from "./model.ts";
import type { TransitLeg } from "./routing.ts";
import type { ScopedSolutions } from "./routingRequest.ts";
import type { BicycleScope } from "./bicyclePermission.ts";

type PublishedRouting = { network: Network; options: Options; baseline: Solution; extended: Solution | null;
  possible?: ScopedSolutions; confirmed?: ScopedSolutions; allTransit?: ScopedSolutions; routingEvidencePending?: boolean };
const sectionKey = (leg: TransitLeg) => JSON.stringify([leg.fromId, leg.toId, leg.departure?.getTime(), leg.arrival?.getTime(),
  leg.service, leg.operator, leg.ojp?.journeyRef, leg.ojp?.operatingDay]);
const sameSection = (a: TransitLeg, b: TransitLeg) => a.fromId === b.fromId && a.toId === b.toId
  && a.departure?.getTime() === b.departure?.getTime() && a.arrival?.getTime() === b.arrival?.getTime()
  && a.service === b.service && a.operator === b.operator && a.ojp?.journeyRef === b.ojp?.journeyRef
  && a.ojp?.operatingDay === b.ojp?.operatingDay;
// This small evidence fingerprint excludes route geometry. Worker results have
// cloned evidence objects, so reference inequality alone would always invalidate.
const evidenceKey = (leg: TransitLeg) => JSON.stringify([leg.bicycleEvidence, leg.bicycleAttributes, leg.stopIdentities,
  leg.formationReference, leg.serviceIdentity, leg.ojp]);
const referenceKey = (leg: TransitLeg) => leg.ojp && JSON.stringify([leg.ojp.journeyRef, leg.ojp.operatingDay,
  leg.ojp.fromRef, leg.ojp.toRef, leg.ojp.fromOrder, leg.ojp.toOrder]);

/** Keep already published candidates conservative while their independent
 * optima are being recalculated. This never discovers/re-ranks missing routes.
 * It must run again at a deadline, including when no refresh was reached. */
export function refreshPublishedRoutingEvidence(session: PublishedRouting): boolean {
  const sections = new Map<string, TransitLeg[]>();
  const currentReferences = new Set<string>();
  for (const { leg } of session.network.edges.values()) if (leg.mode === "transit") {
    const key = sectionKey(leg), current = sections.get(key) ?? []; current.push(leg); sections.set(key, current);
    const reference = referenceKey(leg); if (reference) currentReferences.add(reference);
  }
  let changed = false;
  const scoped = (source: ScopedSolutions, bicycleScope: BicycleScope): ScopedSolutions => {
    // Scope-local copying is essential: possible/confirmed/all-transit can share
    // containers when their eligible graphs were identical at the last solve.
    const copies = new Map<Solution, Solution>();
    const solution = (input: Solution | null): Solution | null => {
      if (!input) return null;
      const cached = copies.get(input); if (cached) return cached;
      let altered = false;
      const options = { ...session.options, bicycleScope };
      const journeys = input.journeys.flatMap(journey => {
        let updated = false, permitted = true;
        const transitLegs = journey.transitLegs.map(leg => {
          if (leg.mode !== "transit") return leg;
          const current = sections.get(sectionKey(leg))?.find(candidate => sameSection(leg, candidate));
          const reference = referenceKey(leg);
          // Re-acquisition can supersede the same OJP reference with different
          // times/identity. Its old journey cannot be repaired by copying rules.
          if (!current && reference && currentReferences.has(reference)) permitted = false;
          let result = leg;
          if (current && evidenceKey(current) !== evidenceKey(leg)) {
            // Keep the journey's actual custody flags and movement metadata.
            result = { ...leg, bicycleEvidence: current.bicycleEvidence, bicycleAttributes: current.bicycleAttributes,
              stopIdentities: current.stopIdentities, formationReference: current.formationReference, serviceIdentity: current.serviceIdentity, ojp: current.ojp };
            updated = true;
          }
          // Always check, even with identical evidence: formation can expire.
          if (!journeyLegAllowed(result, options)) permitted = false;
          return result;
        });
        if (!permitted) { altered = true; return []; }
        if (updated) { altered = true; return [{ ...journey, transitLegs }]; }
        return [journey];
      });
      // Reachable labels depend on the previous evidence/permission frontier.
      // A new full solve, not this guard, restores their validity and optimality.
      const result = altered ? { ...input, journeys, reachable: [] } : input;
      changed ||= altered; copies.set(input, result); return result;
    };
    const baseline = solution(source.baseline)!, extended = solution(source.extended);
    return baseline === source.baseline && extended === source.extended ? source : { baseline, extended };
  };
  if (session.possible) session.possible = scoped(session.possible, "allow-uncertain");
  if (session.confirmed) session.confirmed = scoped(session.confirmed, "confirmed");
  if (session.allTransit) session.allTransit = scoped(session.allTransit, "all-transit");
  const chosen = session.options.bicycleScope === "confirmed" ? session.confirmed
    : session.options.bicycleScope === "all-transit" ? session.allTransit : session.possible;
  const current = chosen ?? scoped({ baseline: session.baseline, extended: session.extended }, session.options.bicycleScope ?? "allow-uncertain");
  session.baseline = current.baseline; session.extended = current.extended;
  if (changed) session.routingEvidencePending = true;
  return changed;
}
