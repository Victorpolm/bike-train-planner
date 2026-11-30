import { parseSwissDateTime, swissDateTimeInput } from "./departure.ts";
import { normalizeCode, operatorCode } from "./normalization.ts";
import { domesticSwissLeg, replacementService } from "./transitScope.ts";
import type { OperatorBicycleRule } from "./operatorBicycleRules.ts";
import type { TransitLeg } from "./routing.ts";
import { OPERATIONAL_RULE_REVIEWS, operationalRuleCurrent } from "./operationalRuleReviews.ts";

// These are review boundaries, not asserted expiry dates of the operator rules.
export const TICINO_REVIEW_FROM = OPERATIONAL_RULE_REVIEWS.flp.from, TICINO_REVIEW_THROUGH = OPERATIONAL_RULE_REVIEWS.flp.usableThrough;
const flpSource = { title: "FLP S60 bicycle regulations", url: "https://flpsa.ch/index/en/regulation/", checked: "2026-11-28" };
const fartSource = { title: "FART bicycle carriage: buses and domestic R70", url: "https://fartiamo.ch/en/bicycle/", checked: "2026-11-28" };
// Official canton calendar: https://www4.ti.ch/dfe/de/uil/legge-lavoro/giorni-festivi-in-ticino-1
// Both 2026 and 2027 lists checked against the canton calendar on 28 November.
// No school-vacation or national-holiday approximation.
const ticinoHolidays = new Set([
  ...["01-01", "01-06", "03-19", "04-06", "05-01", "05-14", "05-25", "06-04", "06-29", "08-01", "08-15", "11-01", "12-08", "12-25", "12-26"].map(d => `2026-${d}`),
  ...["01-01", "01-06", "03-19", "03-29", "05-01", "05-06", "05-17", "05-27", "06-29", "08-01", "08-15", "11-01", "12-08", "12-25", "12-26"].map(d => `2027-${d}`),
]);
type Window = readonly [string, string];
const flpWindows: Window[] = [["06:30", "08:30"], ["16:00", "19:30"]];
const fartWindows: Window[] = [["06:00", "08:00"], ["16:00", "19:00"]];
const intervals = new Map<string, [number, number]>();
function overlapsWeekdayWindow(leg: TransitLeg, windows: Window[], holidayException: boolean) {
  const first = swissDateTimeInput(leg.departure!).slice(0, 10), last = swissDateTimeInput(leg.arrival!).slice(0, 10);
  for (let day = first; day <= last; day = new Date(Date.parse(day) + 86400000).toISOString().slice(0, 10)) {
    const weekday = new Date(day).getUTCDay();
    if (weekday === 0 || weekday === 6 || holidayException && ticinoHolidays.has(day)) continue;
    for (const [start, end] of windows) {
      const key = `${day}/${start}/${end}`;
      let interval = intervals.get(key);
      if (!interval) {
        interval = [+parseSwissDateTime(`${day}T${start}`), +parseSwissDateTime(`${day}T${end}`)];
        intervals.set(key, interval);
      }
      // Occupancy intervals are half-open: alighting exactly at the beginning
      // or boarding exactly at the end does not occupy a restricted interval.
      if (+leg.departure! < interval[1] && +leg.arrival! > interval[0]) return true;
    }
  }
  return false;
}
export function ticinoBicycleRule(leg: TransitLeg): OperatorBicycleRule | null {
  if (leg.mode !== "transit" || replacementService(leg) || !domesticSwissLeg(leg)) return null;
  const op = operatorCode(leg.operator), mode = normalizeCode(leg.category), line = normalizeCode(leg.service).replace(/\s/g, "");
  const flp = op === "FLP" && mode === "S" && /^S?60$/.test(line);
  const fart = op === "FART" && (["B", "BUS", "NFB", "TROLLEYBUS", "COACH"].includes(mode)
    || mode === "R" && /^R?70$/.test(line));
  if (!flp && !fart) return null;
  const review = OPERATIONAL_RULE_REVIEWS[flp ? "flp" : "fart"];
  const current = operationalRuleCurrent(flp ? "flp" : "fart",leg)
    && +leg.arrival! - +leg.departure! <= 2 * 86400000;
  const prohibited = current && overlapsWeekdayWindow(leg, flp ? flpWindows : fartWindows, !flp);
  return { permission: !current ? "unknown" : prohibited ? "prohibited" : "allowed",
    reason: !current ? "rule-expired" : prohibited ? "peak-prohibited" : undefined,
    reservation: current && flp ? "not-required" : "unknown", ticket: "required", source: flp ? flpSource : fartSource,
    reservationPolicy: !current || prohibited ? "unreviewed" : flp ? "explicit" : "no-individual-requirement",
    capacity: { subjectToSpace: true, wheelchairPriority: true, pushchairPriority: true },
    instructions: [flp
      ? "On FLP S60, ordinary bicycles are prohibited Monday–Friday 06:30–08:30 and 16:00–19:30. FLP does not state a public-holiday exception."
      : "On FART buses and domestic R70, ordinary bicycles are prohibited Monday–Friday 06:00–08:00 and 16:00–19:00, except public holidays in Ticino. This rule does not cover international PE72/RE73.",
      ...(flp ? ["Properly bagged bicycles travel as hand luggage. Where bicycle carriage is permitted, no bicycle reservation is required."] : []),
      "Outside restricted times, carry a valid bicycle ticket and load independently. Carriage depends on space; wheelchairs and pushchairs have priority.",
      ...(!current ? [`The operator rule was reviewed on ${review.reviewedAt}. Our operational review covers journeys from ${review.from} through ${review.usableThrough}. This date needs a current rule check; the boundary is not a publisher expiry date.`] : [])] };
}
