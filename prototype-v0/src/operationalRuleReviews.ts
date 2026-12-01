import { swissDateTimeInput } from "./departure.ts";
import type { TransitLeg } from "./routing.ts";

/** Our review horizon is not an effective/expiry date published by an operator.
 * Historical coverage remains available. A fresh review of an unchanged,
 * undated policy adds a bounded operational window; it never renews tariffs,
 * network membership, a holiday calendar or a dated service restriction. */
export type OperationalRuleReview = {
  from: string;
  reviewedAt: string;
  reviewDue: string;
  usableThrough: string;
  previousUsableThrough: string;
  basis: "evergreen-policy" | "edition-awaiting-review";
};
const renewed = (from: string): OperationalRuleReview => ({ from, reviewedAt: "2026-11-28",
  reviewDue: "2026-12-11", usableThrough: "2027-02-26", previousUsableThrough: "2026-12-12", basis: "evergreen-policy" });
// 90 days from the evidence review. The pre-timetable-change review remains due
// on 11 December even though unchanged operational policies need not all stop
// being usable on 13 December. See MAINTENANCE_EVIDENCE_2026-11-28.md.
export const OPERATIONAL_RULE_REVIEWS: Record<string, OperationalRuleReview> = {
  "mbc-bus": renewed("2026-10-11"), bernmobil: renewed("2026-10-11"),
  vbl: renewed("2026-10-11"), "engadin-bus": renewed("2026-10-11"),
  tpf: renewed("2026-10-11"), aags: renewed("2026-10-11"),
  thurbo: renewed("2026-10-11"), transn: renewed("2026-10-11"),
  "zug-bus": renewed("2026-10-11"), "zug-lakes": renewed("2026-10-11"),
  "sob-regional": renewed("2026-11-10"), zentralbahn: renewed("2026-11-02"),
  "sob-mainline": renewed("2026-09-24"), bls: renewed("2026-09-25"), rhb: renewed("2026-10-11"),
  "zvv-bicycle": renewed("2026-09-24"), flp: renewed("2026-11-11"), fart: renewed("2026-11-11"),
  tpg: { from: "2026-10-11", reviewedAt: "2026-11-10", reviewDue: "2026-11-12",
    usableThrough: "2026-12-12", previousUsableThrough: "2026-12-12", basis: "edition-awaiting-review" },
};

export function operationalRuleCurrent(id: string, leg: TransitLeg): boolean {
  const review = OPERATIONAL_RULE_REVIEWS[id];
  if (!review || !leg.departure || !leg.arrival || !Number.isFinite(+leg.departure) || !Number.isFinite(+leg.arrival)
    || +leg.arrival <= +leg.departure) return false;
  return swissDateTimeInput(leg.departure).slice(0, 10) >= review.from
    && swissDateTimeInput(leg.arrival).slice(0, 10) <= review.usableThrough;
}
