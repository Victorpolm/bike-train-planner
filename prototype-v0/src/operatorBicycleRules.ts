import { domesticSwissLeg, swissStopId } from "./transitScope.ts";
export { domesticSwissLeg } from "./transitScope.ts";
import { normalizeCode as norm, normalizeName, operatorCode } from "./normalization.ts";
import { swissDateTimeInput } from "./departure.ts";
import { localOperatorBicycleRule } from "./localTransport.ts";
import { operationalRuleCurrent } from "./operationalRuleReviews.ts";
import { ticinoBicycleRule } from "./ticinoBicycleRules.ts";
import type { ProviderReservationPolicy } from "./providerReservation.ts";
import type { TransitLeg } from "./routing.ts";
import type { BicycleCapacity } from "./bicycleCapacity.ts";

export const SOB_BICYCLES = { title: "SOB bicycle carriage", url: "https://unterwegs.sob.ch/de/stories/velotransport", checked: "2026-11-28" };
export const SOB_RESERVATIONS = { title: "SOB: bicycle reservations are not available",
  url: "https://direkt.sob.ch/themen/einblick/unterwegs-im-zug-mit-gepaeck-velo-oder-kinderwagen", checked: "2026-11-28" };

/** SOB explicitly includes S-Bahn. Reviewed scope is ordinary domestic rail;
 * the review boundary is ours, not an asserted expiry of the operator policy. */
export function sobRegionalRule(leg: TransitLeg) {
  return leg.mode === "transit" && operatorCode(leg.operator) === "SOB" && norm(leg.category) === "S"
    && /^S\s*\d+$/.test(norm(leg.service)) && domesticSwissLeg(leg)
    && !/replacement|ersatz|remplacement/i.test(`${leg.service} ${leg.serviceName ?? ""}`)
    && !!leg.departure && !!leg.arrival && Number.isFinite(+leg.departure) && Number.isFinite(+leg.arrival) && +leg.arrival > +leg.departure
    && operationalRuleCurrent("sob-regional",leg);
}

// Narrow applicability: these are SOB's named mainline services. Do not apply
// their rule to replacement buses, another operator, or an unclassified service.
// A dated prohibition always takes precedence over this published operator rule.
export function sobMainlineRule(leg: TransitLeg) {
  return leg.mode === "transit" && Number.isFinite(leg.departure?.getTime())
    && operatorCode(leg.operator) === "SOB"
    && ["IR", "PE"].includes(norm(leg.category)) && operationalRuleCurrent("sob-mainline",leg);
}

export const SBB_IR_BICYCLES = { title: "SBB: bicycles on InterRegio services",
  url: "https://www.sbb.ch/en/travel-information/individual-needs/travelling-with-bikes/carriage-bikes-train.html", checked: "2026-09-24" };
export function sbbInterRegioRule(leg: TransitLeg) {
  // Limit this reviewed default to domestic SBB IR legs. Do not extrapolate it
  // to international trains, peak-hour S-Bahn/RE restrictions or replacements.
  return leg.mode === "transit" && Number.isFinite(leg.departure?.getTime()) && norm(leg.category) === "IR"
    && operatorCode(leg.operator) === "SBB"
    && domesticSwissLeg(leg);
}

type RuleSource = { title: string; url: string; checked: string };
export type OperatorBicycleRule = {
  permission: "allowed" | "unknown" | "prohibited";
  reason?: "peak-prohibited" | "peak-conditional" | "peak-hours-unpublished" | "rule-expired";
  reservation: "required" | "not-required" | "unknown";
  reservationPolicy?: ProviderReservationPolicy;
  /** Missing reservation information only; unresolved scope must remain false. */
  reservationUnspecified?: boolean;
  capacity?: BicycleCapacity;
  ticket: "required";
  source: RuleSource;
  instructions: string[];
};
const BLS_BICYCLES: RuleSource = { title: "BLS bicycle tickets and carriage conditions",
  url: "https://www.bls.ch/en/fahren/fahrgastinformation/velofahrende/velomitnahme", checked: "2026-11-28" };
const RHB_BICYCLES: RuleSource = { title: "RhB Rail & Bike",
  url: "https://www.rhb.ch/en/transport/rail-bike/", checked: "2026-11-28" };
const ZB_BICYCLES: RuleSource = { title: "Zentralbahn: bicycles on all train lines, no bicycle reservations",
  url: "https://www.zentralbahn.ch/de/planen/im-zug/bequem-reisen-1", checked: "2026-11-28" };
/** Reviewed ordinary rail scope; never applies to replacement buses or foreign legs. */
export function zentralbahnRail(leg: TransitLeg) {
  return leg.mode === "transit" && operatorCode(leg.operator) === "ZB" && domesticSwissLeg(leg)
    && ["S", "R", "RE", "IR", "PE"].includes(norm(leg.category))
    && !/replacement|ersatz|remplacement/i.test(`${leg.service} ${leg.serviceName ?? ""}`)
    && !!leg.departure && !!leg.arrival && Number.isFinite(+leg.departure) && Number.isFinite(+leg.arrival) && +leg.arrival >= +leg.departure
    && operationalRuleCurrent("zentralbahn",leg);
}
export function isSbb(leg: TransitLeg) {
  return operatorCode(leg.operator) === "SBB";
}
const ruleDateFormat = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Zurich", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" });
const ruleDateCache = new Map<number, { year: number; month: number; day: number; hour: number; weekday: number }>();
function localDate(date: Date) {
  const timestamp = +date;
  // Modern Zurich offsets use whole hours, including both DST transitions.
  // Keep exact instants before the epoch for historical sub-hour offsets.
  const key = timestamp < 0 ? timestamp : Math.floor(timestamp / 3_600_000);
  const cached = ruleDateCache.get(key);
  if (cached) return cached;
  const parts = ruleDateFormat.formatToParts(date);
  const get = (name: string) => Number(parts.find(p => p.type === name)?.value);
  const value = { year: get("year"), month: get("month"), day: get("day"), hour: get("hour"),
    weekday: new Date(Date.UTC(get("year"), get("month") - 1, get("day"))).getUTCDay() };
  if (ruleDateCache.size >= 4096) ruleDateCache.clear();
  ruleDateCache.set(key, value);
  return value;
}
function regionalBicycleWindow(leg: TransitLeg): { morning: [number, number]; label: string } {
  const names = [leg.from, leg.to].join(" ");
  const points = [leg.fromPoint, leg.toPoint].filter(p => p !== undefined);
  const zurich = norm(leg.category) === "S" && (/\bZürich\b|\bWinterthur\b|\bStadelhofen\b|\bUrdorf\b|\bBirmensdorf ZH\b/.test(names)
    || points.length === 2 && points.every(p => p.lat >= 47.15 && p.lat <= 47.7 && p.lon >= 8.2 && p.lon <= 8.95));
  const ticino = /\bLugano\b|\bBellinzona\b|\bLocarno\b|\bChiasso\b|\bMendrisio\b/.test(names)
    || points.length === 2 && points.every(p => p.lat >= 45.8 && p.lat <= 46.35 && p.lon >= 8.6 && p.lon <= 9.15);
  return zurich ? { morning: [6, 8], label: "Zürich S-Bahn" } : ticino ? { morning: [7, 9], label: "Ticino S/RE" }
    : { morning: [6, 9], label: "Regional network not established" };
}
function overlapsRegionalPeak(leg: TransitLeg) {
  const window = regionalBicycleWindow(leg);
  const start = leg.departure!.getTime(), end = leg.arrival?.getTime() ?? start;
  // Check every local hour touched, including a restriction entirely between
  // departure and arrival. Use real instants so midnight and DST remain sound.
  for (let time = start; time <= Math.max(start, end); time = Math.min(time + 60 * 60_000, end)) {
    const d = localDate(new Date(time));
    if (d.weekday >= 1 && d.weekday <= 5 && (d.hour >= window.morning[0] && d.hour < window.morning[1] || d.hour >= 16 && d.hour < 19)) return true;
    if (time >= end) break;
  }
  return false;
}
// Gregorian Easter, used solely for the published IC reservation calendar.
function easter(year: number) {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451), month = Math.floor((h + l - 7 * m + 114) / 31);
  return Date.UTC(year, month - 1, (h + l - 7 * m + 114) % 31 + 1);
}
// SBB's 2026 designation table, p13, identifies 900–909 as the ordinary
// Genève-Aéroport–Lausanne–Bern–Zürich–Chur IC family, without an IC line number:
// https://company.sbb.ch/content/dam/internet/corporate/downloads/de/sbb-als-geschaeftspartner/flotte-unterhalt/onestopshop/Bezeichnung-der-zuege-2026.pdf.sbbdownload.pdf
// Boarded-stop scope was checked against 2026 official field 900 (903 on p3):
// https://widgets.oev-info.ch/publikation/jahresfpl/900.pdf
// Reviewed 2026-11-29. Do not roll this allocation into a new timetable year.
const domesticIc900Stops = new Set(["8503000", "8509411", "8509002", "8509000"]); // Zürich HB, Sargans, Landquart, Chur
function reviewedDomesticIc900(leg: TransitLeg): boolean {
  const train = leg.formationReference, ref = leg.ojp;
  if (leg.mode !== "transit" || !isSbb(leg) || norm(leg.category) !== "IC" || norm(leg.service) !== "IC"
    || leg.serviceName && norm(leg.serviceName) !== "IC" || !train || !ref || !/^90\d$/.test(train.trainNumber)
    || operatorCode(train.operator) !== "SBB" || train.evu !== "SBBP"
    || !ref.journeyRef || !ref.fromRef || !ref.toRef || train.journeyRef !== ref.journeyRef || train.operatingDay !== ref.operatingDay
    || !Number.isInteger(ref.fromOrder) || ref.fromOrder < 1 || !Number.isInteger(ref.toOrder) || ref.toOrder <= ref.fromOrder
    || !leg.departure || !leg.arrival || !Number.isFinite(+leg.departure) || !Number.isFinite(+leg.arrival)
    || +leg.arrival <= +leg.departure
    || Date.parse(train.departure) !== +leg.departure || Date.parse(ref.departure) !== +leg.departure
    || Date.parse(train.arrival) !== +leg.arrival || Date.parse(ref.arrival) !== +leg.arrival
    || !normalizeName(leg.from) || !normalizeName(leg.to)
    || normalizeName(train.from) !== normalizeName(leg.from) || normalizeName(train.to) !== normalizeName(leg.to)) return false;
  const day = swissDateTimeInput(leg.departure).slice(0, 10);
  if (day !== ref.operatingDay || day < "2025-12-14" || day > "2026-12-12"
    || swissDateTimeInput(leg.arrival).slice(0, 10) > "2026-12-12") return false;
  const from = swissStopId(leg, "departure"), to = swissStopId(leg, "arrival");
  return !!from && !!to && from !== to && domesticIc900Stops.has(from) && domesticIc900Stops.has(to);
}
export function sbbIcReservation(leg: TransitLeg): "required" | "not-required" | "unknown" {
  if (!leg.departure || !Number.isFinite(+leg.departure)) return "unknown";
  const category = norm(leg.category), line = norm(leg.service).replace(/\s/g, "");
  if (["EC", "ICE", "RJX"].includes(category)) return "required";
  if (category !== "IC") return "not-required";
  // The published all-year exception concerns the international IC corridor, not every service labelled IC4.
  const corridor = new Set(["8503000", "8503006", "8503400"]);
  const from = swissStopId(leg, "departure"), to = swissStopId(leg, "arrival");
  if (from && to && corridor.has(from) && corridor.has(to) && from !== to && (from === "8503400" || to === "8503400")) return "required";
  // IC without a Swiss line identifier could be the year-round international IC.
  // Never infer an exemption merely because both boarded stops are in Switzerland.
  if (!/^IC(?:1|2|3|5|6|8|21|51|61|81)$/.test(line) && !reviewedDomesticIc900(leg)) return "unknown";
  const date = localDate(leg.departure), md = date.month * 100 + date.day;
  if (md < 321 || md > 1031) return "not-required";
  if (["IC2", "IC21", "IC5", "IC51"].includes(line)) return "required";
  const day = Date.UTC(date.year, date.month - 1, date.day);
  const holiday = [-3, 1, 38, 39, 50].some(offset => day === easter(date.year) + offset * 86400000) || md === 801;
  return date.weekday === 0 || date.weekday >= 5 || holiday ? "required" : "not-required";
}

// Published rules apply to one adult travelling with a standard unfolded bike.
// Exact dated restrictions are resolved separately and always take precedence.
export function operatorBicycleRule(leg: TransitLeg): OperatorBicycleRule | null {
  if (leg.mode !== "transit" || !leg.departure || !Number.isFinite(leg.departure.getTime())) return null;
  const category = norm(leg.category), operator = operatorCode(leg.operator);
  if (["EV", "SEV"].includes(category) || /replacement|ersatz|remplacement/i.test(`${leg.service} ${leg.serviceName ?? ""}`)) return null;
  const local = localOperatorBicycleRule(leg);
  if (local) return local;
  const ticino = ticinoBicycleRule(leg);
  if (ticino) return ticino;
  if (sobRegionalRule(leg)) return { permission: "allowed", reservation: "not-required", ticket: "required", source: SOB_RESERVATIONS,
    capacity: { subjectToSpace: true },
    instructions: ["Bicycle spaces on SOB S-Bahn trains cannot be reserved. Carriage is subject to available room and the crew’s decision.",
      "Carry a bicycle ticket or pass, load and unload independently, and keep doors and passageways clear. Dated service restrictions take precedence."] };
  if (zentralbahnRail(leg)) return { permission: "allowed", reservation: "not-required", ticket: "required", source: ZB_BICYCLES, capacity: { subjectToSpace: true },
    instructions: ["Zentralbahn permits self-loaded bicycles on all its train lines. Bicycle spaces cannot be reserved; carriage depends on available room.",
      "Carry a bicycle ticket, Bike Day Pass or valid annual bike pass. Use the designated bicycle area and load/unload independently."] };
  if (["SZU", "SZU-SZU", "SIHLTAL ZÜRICH UETLIBERG BAHN"].includes(operator)
    && /^S\s*10$/.test(norm(leg.service)) && leg.from !== leg.to
    && [leg.from, leg.to].some(name => /^(Uetliberg|Ringlikon)$/.test(name ?? "")))
    return { permission: "prohibited", reservation: "not-required", ticket: "required",
      source: { title: "ZVV: Uitikon Waldegg–Uetliberg bicycle restriction", url: "https://www.zvv.ch/en/travelcards-and-tickets/tickets/self-service-bicycle-transport.html", checked: "2026-09-27" },
      instructions: ["Unfolded bicycles cannot be carried between Uitikon Waldegg and Uetliberg. This rule does not prohibit travel on the lower part of S10 or on S12."] };
  if (sobMainlineRule(leg)) return { permission: "allowed", reservation: "not-required", ticket: "required", source: SOB_BICYCLES, capacity: { subjectToSpace: true },
    instructions: ["Use a bicycle ticket or pass and the designated bicycle compartment. Load and unload the bicycle yourself.",
      "Bicycle spaces on these SOB services cannot be reserved. Carriage depends on space."] };
  if (operator === "BLS" && ["S", "R", "RE", "IR", "B", "BUS", "BAT", "SHIP", "BOAT"].includes(category) && operationalRuleCurrent("bls",leg)) {
    const peakUnspecified=["B","BUS","BAT","SHIP","BOAT"].includes(category);
    return { permission: peakUnspecified?"unknown":"allowed", reason:peakUnspecified?"peak-hours-unpublished":undefined,
      reservation: "not-required", ticket: "required", source: BLS_BICYCLES, capacity: { subjectToSpace: true },
      instructions: ["A bicycle ticket or pass is required. BLS carries bicycles without reservation, when space permits.",
        "Load your bicycle yourself; use its designated area and give priority to wheelchairs and pushchairs.",
        ...(peakUnspecified?["BLS publishes peak-time restrictions for buses and boats without exact hours. Confirm this departure's carriage permission; no reservation does not establish permission."]:[])] };
  }
  if (operator === "RHB"
    && ["S", "R", "RE", "IR"].includes(category) && domesticSwissLeg(leg)) {
    return { permission: operationalRuleCurrent("rhb",leg)?"allowed":"unknown", reservation: "unknown", reservationPolicy: operationalRuleCurrent("rhb",leg) ? "no-individual-requirement" : "unreviewed", ticket: "required", source: RHB_BICYCLES, capacity: { subjectToSpace: true },
      instructions: ["Carry your passenger ticket and a bicycle ticket or pass. Load and unload the bicycle yourself in the marked compartment or luggage car.",
        "Be at the loading area in good time. Dated exclusions override this ordinary-service rule; space is limited.",
        "Groups of ten or more cannot self-load bicycles and need separate advance arrangements. This is distinct from an individual bicycle-space reservation."] };
  }
  if (!isSbb(leg) || !domesticSwissLeg(leg) || !["IC", "IR", "RE", "S", "R", "EC", "ICE", "RJX"].includes(category)) return null;
  // During regional rush-hour windows the timetable must establish carriage.
  // Missing regional geography must not create an overbroad permission default.
  const possiblePeakRestriction = ["S", "RE"].includes(category) && overlapsRegionalPeak(leg);
  return { permission: possiblePeakRestriction ? "unknown" : "allowed", ticket: "required",
    reason: possiblePeakRestriction ? "peak-conditional" : undefined,
    reservation: sbbIcReservation(leg), reservationPolicy: category === "IC" ? "calendar-dependent" : "explicit", capacity: { subjectToSpace: true }, source: { ...SBB_IR_BICYCLES, title: "SBB bicycle carriage and reservation calendar", checked: reviewedDomesticIc900(leg) ? "2026-11-29" : "2026-11-01" },
    instructions: ["Carry a bicycle ticket or pass as well as your passenger ticket or travelcard. Your adult GA does not include bicycle carriage.",
      "Load and unload the bicycle yourself. Use the marked bicycle area, remove bulky luggage and keep doors clear.",
      ...(possiblePeakRestriction ? [regionalBicycleWindow(leg).label + ": limited weekday bicycle carriage in the morning and 16:00–19:00. Missing dated permission remains unknown, not prohibited."] : []),
      ...(sbbIcReservation(leg) === "required" ? ["Reserve the bicycle place before departure in SBB Mobile or on SBB.ch. Follow the coach number on the reservation."] : [])] };
}
