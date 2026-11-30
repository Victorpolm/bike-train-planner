/** Reservation review of a provider's individual-bicycle policy. These are
 * policy semantics, not live space, permission or the policy review's expiry. */
export type ProviderReservationPolicy = "explicit" | "no-individual-requirement"
  | "calendar-dependent" | "service-dependent" | "unreviewed";

type ProviderRule = {
  reservation: "required" | "not-required" | "unknown";
  reservationPolicy?: ProviderReservationPolicy;
  source: { title: string; url: string; checked: string };
};

export function reservationNeedsDatedCheck(rule: Pick<ProviderRule, "reservationPolicy"> | null | undefined) {
  return rule?.reservationPolicy === "calendar-dependent" || rule?.reservationPolicy === "service-dependent";
}

/** One rule for all modes/providers. The caller must match the reviewed policy
 * to the service and retain explicit dated conditions ahead of this default.
 * Silence in an unreviewed policy, or missing timetable data alone, is not it. */
export function publishedBicycleReservation(rule: ProviderRule | null | undefined) {
  if (!rule) return null;
  if (rule.reservation !== "unknown") return { reservation: rule.reservation, source: rule.source, inferred: false };
  if (rule.reservationPolicy !== "no-individual-requirement") return null;
  return { reservation: "not-required" as const, source: rule.source, inferred: true };
}
