import { localPolicy, localPolicyCurrent } from "./localTransport.ts";
import { busCarriage, isBus } from "./busCarriage.ts";
import { swissStopId } from "./transitScope.ts";
import { carriageForLeg } from "./bicycleCarriage.ts";
import { operatorBicycleRule } from "./operatorBicycleRules.ts";
import { reservationGap } from "./reservationCoverage.ts";
import type { TransitLeg } from "./routing.ts";
import type { TravelProfile } from "./travelProfile.ts";

/** A missing reservation is different from missing permission or bike fit. */
export function bicycleStatus(leg: TransitLeg, profile?: TravelProfile) {
  const rule = carriageForLeg(leg, profile);
  const operatorRule = operatorBicycleRule(leg);
  const conflict = !!rule.evidence?.conditions.some(n => /conflicting reservation/i.test(n));
  const international = !!rule.evidence?.conditions.some(n => /restricted to international travel/i.test(n));
  const handling = rule.evidence?.handling;
  const local = localPolicy(leg), bus = busCarriage(leg);
  const expired = rule.permission === "uncertain" && (!!local && !localPolicyCurrent(leg) || bus?.reason === "rule-expired" || operatorRule?.reason === "rule-expired");
  const peakRestricted = rule.permission === "uncertain" && operatorRule?.reason === "peak-conditional";
  const peakUnspecified = rule.permission === "uncertain" && operatorRule?.reason === "peak-hours-unpublished";
  const unidentified = (["departure", "arrival"] as const).some(end => {
    const id = end === "departure" ? leg.fromId : leg.toId;
    const endpoint = end === "departure" ? leg.stationDeparture : leg.stationArrival;
    return id?.startsWith("ch:1:sloid:") && !swissStopId(leg, end) && !endpoint?.stationId;
  });
  const profileUnverified = rule.profileRule.permission === "uncertain";
  const reservationIssue = reservationGap(leg, profile);
  const reservationVerdict = conflict ? "Reservation rules conflict for this service"
    : rule.bikeReservation === "required" ? "Reservation required"
    : rule.bikeReservation === "not-required" ? "No reservation required"
    : "Reservation requirement not verified";
  // Retain the underlying evidence for audits, but never present a reservation
  // verdict as travel advice for an unboardable or unverified bicycle journey.
  const reservationApplicability = rule.permission === "prohibited" ? "not-applicable"
    : rule.permission === "confirmed" ? "applicable" : "conditional";
  // Keep the existing non-bus summary; bus acceptance always leads when uncertain.
  const reservationWithSpace = !isBus(leg) && peakUnspecified && !expired && !profileUnverified && !international && !unidentified
    && !handling?.unresolved && !handling?.bagRequired && !conflict
    && rule.bikeReservation === "not-required" && rule.capacity?.subjectToSpace === true;
  const reservation = reservationApplicability === "not-applicable" ? "Not applicable — bicycles are not permitted"
    : reservationApplicability === "conditional" && !reservationWithSpace ? `If bicycle carriage is permitted: ${reservationVerdict.toLowerCase()}` : reservationVerdict;
  const reservationBasis = (reservationApplicability === "applicable" || reservationApplicability === "conditional" && !!rule.generalReservationRule)
    && rule.bikeReservation === "not-required" && !rule.profileRule.reservationExempt
    && rule.evidence?.prerequisites?.bikeReservation !== "not-required" && rule.reservationSource
      ? { label: rule.generalReservationRule ? "General rule" : rule.nationalRule ? "Timetable rule" : "Published rule",
        explanation: rule.generalReservationRule ? rule.generalReservationRule.explanation : rule.providerPolicyInference
          ? `The reviewed ${rule.reservationSource.title} permits bicycle carriage and specifies no individual bicycle reservation requirement or seasonal reservation exception for this service. The published policy therefore establishes no reservation required; space and other carriage restrictions still apply.`
          : `No reservation is required according to ${rule.reservationSource.title}. This conclusion uses the applicable published rule, rather than a no-reservation statement supplied for this departure.` }
      : null;
  const permission = rule.permission === "prohibited" ? handling?.foldingOnly ? "Bikes not allowed · Folding bikes only" : "Bikes not allowed on this section"
    : expired ? "Bicycle rule needs updating"
    : profileUnverified ? "Bicycle configuration needs checking"
    : international ? "Bikes restricted to international travel"
    : rule.permission === "confirmed" ? handling?.bagRequired ? "Bikes allowed · Bag required" : rule.profileRule.handLuggage ? "Bike accepted as hand luggage" : "Bikes allowed"
    : unidentified ? "Station identity needs checking" : peakUnspecified ? "Bicycle carriage depends on peak hours" : peakRestricted ? "Peak-hour bicycle permission needs checking"
    : isBus(leg) ? "Bicycle carriage not verified for this bus" : "Bicycle information missing for this service";
  const capacity = (rule.permission === "confirmed" || reservationWithSpace) && rule.capacity?.subjectToSpace ? "Carriage subject to available space" : null;
  const title = rule.permission === "confirmed" ? `${permission} · ${reservation}${capacity ? ` · ${capacity}` : ""}`
    : reservationWithSpace ? `${reservation} · ${capacity}` : permission;
  const carriageNotice = reservationWithSpace ? permission
    : isBus(leg) && reservationApplicability === "conditional" ? reservation : null;
  const explanation = rule.permission === "prohibited" ? handling?.foldingOnly ? "This service only accepts folding bicycles. Re.route currently plans for ordinary bicycles, so it is excluded from bike-compatible routes." : operatorRule?.reason === "peak-prohibited" ? operatorRule.instructions[0] : "A restriction applies to this section or your bicycle configuration. Choose a permitted service."
    : expired ? (bus?.reason === "rule-expired" ? bus.instructions.join(" ") : operatorRule?.instructions.at(-1)) || "The applicable bicycle rule is outside its reviewed dates and needs updating."
    : profileUnverified ? rule.profileRule.guidance.join(" ")
    : international ? "The service only accepts bicycles on qualifying international journeys; eligibility for your section is not established."
    : handling?.bagRequired ? "Put the bicycle in a transport bag before boarding. " + handling.instructions.join(" ") + " Ticket, reservation and available-space conditions remain separate." + (conflict ? " The provider supplies conflicting reservation conditions; resolve these before boarding." : "")
    : conflict ? "The service supplies both a reservation requirement and an exemption. Do not board without resolving this conflict."
    : rule.permission === "confirmed" ? rule.bikeReservation === "unknown"
      ? `Bicycle carriage is established. ${reservationIssue?.message ?? "The reservation requirement needs checking."}`
      : "Use the marked bicycle area. Permission does not confirm a free space or book a reservation."
    : unidentified ? "The provider’s stop reference could not be matched to the official station register. Applicable local rules cannot be selected until this identity is resolved."
    : operatorRule?.instructions.join(" ") || (rule.evidence?.source.url.includes("ojptripinforequest")
      ? "The exact service and boarded section were checked. The provider still supplies no usable bicycle permission, and no reviewed operator rule resolves it. A missing symbol is not a ban."
      : !leg.ojp ? "This timetable result has no exact service reference for a detailed bicycle check. No applicable operator rule establishes permission for this departure."
      : "No explicit bicycle-carriage information or applicable reviewed operator rule covers this dated service. Absence of a symbol does not mean bicycles are prohibited.");
  const reason = handling?.foldingOnly ? "folding-only" : conflict || handling?.bagRequired && handling.bagProhibited ? "conflicting-evidence"
    : handling?.unresolved ? "packing-unverified" : expired ? "rule-expired"
    : profileUnverified ? "profile-unverified" : international ? "international-only"
    : peakUnspecified ? "peak-hours-unpublished" : peakRestricted ? "peak-conditional" : rule.permission === "prohibited" && operatorRule?.reason === "peak-prohibited" ? "peak-prohibited"
    : rule.permission === "confirmed" || rule.permission === "prohibited" ? null
    : unidentified ? "identifier-unrecognised" : "no-applicable-rule";
  return { title, permission, reservation, reservationApplicability, capacity, carriageNotice, reservationBasis, reservationIssue, explanation, conflict, reason,
    icon: rule.permission === "prohibited" ? "prohibited" as const
      : rule.permission !== "confirmed" || conflict ? "unverified" as const
      : rule.bikeReservation === "required" ? "reservation" as const : "allowed" as const };
}
