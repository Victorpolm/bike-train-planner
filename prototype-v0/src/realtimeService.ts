import { withTripInfoRule } from "./bicycleCarriage.ts";
import type { OjpDetails, OjpServiceIdentity } from "./ojp.ts";
import type { TransitLeg } from "./routing.ts";
import { normalizeCode, normalizeName, operatorCode } from "./normalization.ts";

function refreshedFormationReference(leg: TransitLeg, details: OjpDetails, observed: OjpServiceIdentity) {
  const candidate = details.formationReference ?? leg.formationReference;
  if (!candidate) return undefined;
  const contradicted = observed.trainNumber !== undefined && observed.trainNumber !== candidate.trainNumber
    || observed.operator !== undefined && operatorCode(observed.operator) !== operatorCode(candidate.operator)
    || observed.mode !== undefined && observed.mode !== "rail"
    || observed.category !== undefined && normalizeCode(observed.category) !== normalizeCode(leg.category ?? "")
    || observed.from !== undefined && normalizeName(observed.from) !== normalizeName(candidate.from)
    || observed.to !== undefined && normalizeName(observed.to) !== normalizeName(candidate.to);
  return contradicted ? undefined : candidate;
}

/** The TripInfo parser has already matched the exact dated boarded segment.
 * Apply its requirements as well as its times; a replacement can change both. */
export function applyRealtimeService(leg: TransitLeg, details: OjpDetails): TransitLeg {
  if (!leg.ojp || !leg.departure || !leg.fromId || !leg.toId) return leg;
  const initial = leg.bicycleEvidence ?? {
    permission: "unknown" as const, fromId: leg.fromId, toId: leg.toId,
    departure: leg.departure.toISOString(), service: leg.service, operator: leg.operator ?? null,
    conditions: [], source: { title: "OJP dated service", url: "https://opentransportdata.swiss/en/cookbook/open-journey-planner-ojp-landing-page/", checked: details.checked },
  };
  const reference = details.formationReference;
  const serviceIdentity: OjpServiceIdentity = { ...leg.serviceIdentity,
    ...(reference ? { trainNumber: reference.trainNumber, operator: reference.operator, mode: "rail",
      from: reference.from, to: reference.to } : {}), ...details.serviceIdentity };
  return { ...leg, realtime: details.realtime ?? leg.realtime, serviceIdentity,
    stopIdentities: details.stopIdentities ?? leg.stopIdentities,
    // Partial observations can revoke identity even when a complete new
    // formation reference cannot be built. True omission preserves it.
    formationReference: refreshedFormationReference(leg, details, serviceIdentity),
    bicycleEvidence: { ...withTripInfoRule(initial, details.rule, details.checked), formation: details.formation },
    bicycleAttributes: details.rule.attributes };
}

/** The selected journey remains an immutable search result. Refresh its last
 * same-section overlay so missing fields cannot resurrect that older evidence. */
export function applySelectedRealtimeService(leg: TransitLeg, details: OjpDetails, previous?: Partial<TransitLeg>) {
  return applyRealtimeService({ ...leg, ...previous }, details);
}
