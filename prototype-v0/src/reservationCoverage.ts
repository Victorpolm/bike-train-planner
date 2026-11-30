import { carriageForLeg } from "./bicycleCarriage.ts";
import { operatorIdentity } from "./operatorIdentity.ts";
import { swissStopId } from "./transitScope.ts";
import type { TransitLeg } from "./routing.ts";
import type { TravelProfile } from "./travelProfile.ts";

export function reservationGap(leg: TransitLeg, profile?: TravelProfile) {
  const rule = carriageForLeg(leg, profile);
  if (leg.mode !== "transit" || rule.permission === "prohibited" || rule.bikeReservation !== "unknown") return null;
  const conditions = rule.evidence?.conditions.join(" ") ?? "";
  if (/conflicting reservation/i.test(conditions)) return { code: "conflicting-evidence", message: "The sources disagree about bicycle reservations for this service." };
  if (rule.guidance.some(s => /outside.*review|expired|needs updating/i.test(s))) return { code: "rule-expired", message: "The published rule needs reviewing for this travel date." };
  if (rule.profileRule.permission === "uncertain") return { code: "bicycle-conditions", message: "Reservation conditions for this bicycle configuration need checking." };
  if (rule.generalReservationRule?.reservation === "unknown") return { code: "reservation-exception", message: rule.generalReservationRule.explanation };
  const check = rule.evidence?.detailCheck;
  if (check?.status === "failed") return { code: "lookup-failed", message: "The detailed reservation check was unavailable. Retry the service check." };
  if (check?.status === "no-match") return { code: "lookup-unmatched-section", message: "The exact-section search did not return this dated service. That check could not verify its bicycle or reservation conditions." };
  if (!leg.ojp) return { code: "missing-service-reference", message: "This result has no exact service reference for a reservation lookup." };
  if (!swissStopId(leg, "departure") || !swissStopId(leg, "arrival")) return { code: "unmatched-section", message: "The travelled section is outside verified Swiss station coverage; local reservation rules cannot be applied." };
  if (!operatorIdentity(leg.operator) && /^ojp:|^ch:1:sboid:/i.test(leg.operator ?? "")) return { code: "unmatched-operator", message: "The operator identifier has no verified reservation-policy match." };
  if (!check) return { code: "lookup-not-attempted", message: "A detailed reservation lookup has not run for this departure yet." };
  if (check.status === "budget-exhausted") return { code: "lookup-budget", message: "The automatic check limit was reached. Open the service details to check this departure." };
  const timetable = rule.evidence?.reservationTimetable;
  if (timetable?.status === "out-of-period") return { code: "timetable-expired", message: "This travel date is outside the imported reservation timetable; no published rule resolves it." };
  if (timetable?.status === "ambiguous") return { code: "timetable-ambiguous", message: "The reservation timetable has multiple possible matches for this dated section. None can establish its requirement." };
  if (timetable?.status === "unmatched-section") return { code: "timetable-unmatched-section", message: "The reservation timetable could not match the exact boarded section. No applicable published rule resolves it." };
  if (timetable?.status === "unavailable") return { code: "timetable-unavailable", message: "The imported reservation timetable was unavailable for this check. No applicable published rule resolves it." };
  if (timetable?.status === "no-match") return { code: "timetable-no-match", message: "No matching reservation requirement was found in the imported timetable. This index contains reservation requirements only, so a missing match does not establish an exemption." };
  return { code: "policy-missing", message: "The detailed service response has no usable reservation condition, and no applicable published rule fills the gap." };
}
export function reservationCoverage(legs: TransitLeg[], profile?: TravelProfile) {
  const services = legs.filter(l => l.mode === "transit");
  const counts = { total: services.length, required: 0, notRequired: 0, notApplicable: 0, unresolved: 0 };
  const gaps: Record<string, number> = {};
  for (const leg of services) {
    const rule = carriageForLeg(leg, profile), gap = reservationGap(leg, profile);
    if (rule.permission === "prohibited") counts.notApplicable++;
    else if (rule.bikeReservation === "required") counts.required++;
    else if (rule.bikeReservation === "not-required") counts.notRequired++;
    else { counts.unresolved++; gaps[gap!.code] = (gaps[gap!.code] ?? 0) + 1; }
  }
  return { ...counts, gaps };
}
