import { OPERATIONAL_RULE_REVIEWS, operationalRuleCurrent } from "./operationalRuleReviews.ts";
import { replacementService, domesticSwissLeg } from "./transitScope.ts";
import type { ProviderReservationPolicy } from "./providerReservation.ts";
import { normalizeCode as normalize, operatorCode } from "./normalization.ts";
import type { TransitLeg } from "./routing.ts";
import { localOperatorBicycleRule, localPolicy } from "./localTransport.ts";

export type BusPreference = "known-rules" | "include-unknown" | "no-buses";
export type BusCarriage = {
  permission: "conditional" | "not-allowed" | "unknown";
  operator: string;
  verifiesPermission?: boolean;
  reason?: "rule-expired";
  reservation: "check-service" | "unknown" | "not-applicable";
  reservationPolicy?: ProviderReservationPolicy;
  reservationAvailability: "unknown";
  capacity: "unknown";
  ticket: "required" | "check-fare" | "unknown" | "not-applicable";
  instructions: readonly string[];
  source?: { title: string; url: string; checked: string };
};

const POSTBUS = { title: "PostBus bicycle rules", url: "https://www.postauto.ch/en/travel-and-services/travel-advice-and-reservations/travelling-with-a-bike", checked: "2026-11-10" };
const ZVV = { title: "ZVV bicycle rules", url: "https://www.zvv.ch/en/travelcards-and-tickets/tickets/self-service-bicycle-transport.html", checked: "2026-11-28" };
const TPG = { title: "tpg bicycle rules", url: "https://www.tpg.ch/en/travel/helpful-tips/cyclists", checked: "2026-09-24" };
export const ZVV_BIKE_REVIEW = { validFrom: OPERATIONAL_RULE_REVIEWS["zvv-bicycle"].from,
  validThrough: OPERATIONAL_RULE_REVIEWS["zvv-bicycle"].usableThrough };
const zvvCurrent = (leg: TransitLeg) => operationalRuleCurrent("zvv-bicycle",leg);
const postbus = new Set(["PAG", "POSTAUTO", "POSTAUTO AG", "POSTBUS", "OJP:801"]);
const zvvOperators: Record<string, string> = {
  VBZ: "VBZ", "VERKEHRSBETRIEBE ZÜRICH": "VBZ", VBG: "VBG", "VERKEHRSBETRIEBE GLATTAL": "VBG",
  VZO: "VZO", "VERKEHRSBETRIEBE ZÜRICHSEE UND OBERLAND": "VZO", STBW: "Stadtbus Winterthur", "STADTBUS WINTERTHUR": "Stadtbus Winterthur",
};
const prohibited: Record<string, string> = {
  ABF: "Autobus Freienbach", "AUTOBUS FREIENBACH": "Autobus Freienbach",
  BRER: "Bus Rapperswil/Jona", "BUS RAPPERSWIL/JONA": "Bus Rapperswil/Jona",
};

export function isBus(leg: TransitLeg): boolean {
  // Use the provider's vehicle category, never a stop name or line number.
  return leg.mode === "transit" && ["B", "BUS", "NFB", "TROLLEYBUS", "COACH", "EV", "SEV"].includes(normalize(leg.category));
}

// Reviewed policies can establish permission for a matching mode/operator.
// Conditions (ticket, space) are separate; dated prohibitions take precedence.
export function busCarriage(leg: TransitLeg): BusCarriage | null {
  if (!isBus(leg) && !(leg.mode === "transit" && ["T", "TRAM"].includes(normalize(leg.category)))) return null;
  const operator = operatorCode(leg.operator);
  const unknown: BusCarriage = {
    permission: "unknown", operator: leg.operator || "Operator not supplied",
    reservation: "unknown", reservationAvailability: "unknown", capacity: "unknown", ticket: "unknown",
    instructions: ["Ask the operator whether this departure accepts a standard, unfolded bicycle, and check tickets and reservations before travelling."],
  };
  if (prohibited[operator]) return { ...unknown, operator: prohibited[operator], permission: "not-allowed",
    reservation: "not-applicable", ticket: "not-applicable", source: ZVV,
    instructions: ["The published operator rules exclude bicycle transport. This bus is excluded from journeys with your unfolded bicycle."] };
  // Replacement vehicles must not inherit an operator's ordinary bus policy.
  if (replacementService(leg)) return { ...unknown,
    instructions: ["This is a replacement service. Confirm bicycle carriage directly for this departure; ordinary operator rules may not apply."] };
  const local = localOperatorBicycleRule(leg);
  if (local) return { ...unknown, operator: localPolicy(leg)!.name,
    permission: local.permission === "allowed" ? "conditional" : local.permission === "prohibited" ? "not-allowed" : "unknown",
    verifiesPermission: local.permission === "allowed", ticket: "required", source: local.source, instructions: local.instructions };
  // Unlike the reviewed city-wide policies, PostBus publishes line-specific
  // prohibitions and seasonal reservation exceptions. Generic space guidance
  // cannot verify the chosen departure; keep unknown until dated evidence.
  if (isBus(leg) && postbus.has(operator)) return { ...unknown, operator: "PostBus", permission: "conditional", ticket: "required",
    reservation: "check-service", reservationPolicy: "calendar-dependent", source: POSTBUS, instructions: [
      "Check this departure in the official timetable: some routes prohibit bicycles. Selected tourist routes require a bike reservation from May to October.",
      "Have a bicycle ticket or pass and make any required reservation before departure. Load and unload the bike yourself, using the rack or trailer when provided.",
      "Space is limited; the driver decides if necessary. Wheelchairs and pushchairs have priority. Keep doors and aisles clear.",
    ] };
  if (zvvOperators[operator] && !zvvCurrent(leg)) return { ...unknown, operator: zvvOperators[operator], reason: "rule-expired", source: ZVV,
    instructions: [`The ${zvvOperators[operator]} bicycle rule was reviewed on ${ZVV.checked}. It covers journeys from ${ZVV_BIKE_REVIEW.validFrom} through ${ZVV_BIKE_REVIEW.validThrough}; this journey needs a current rule check.`] };
  if (zvvOperators[operator]) return { ...unknown, operator: zvvOperators[operator], permission: "conditional", verifiesPermission: true,
    reservationPolicy: domesticSwissLeg(leg) ? "no-individual-requirement" : "unreviewed",
    ticket: "required", source: ZVV, instructions: [
      "A clean bicycle can travel if there is enough space and you have a valid bicycle ticket. Carriage is not guaranteed.",
      "Load and unload it yourself. Use the second door from the front on buses or the rear section of trams. Dated service restrictions take precedence.",
    ] };
  if (["TPG", "TRANSPORTS PUBLICS GENEVOIS"].includes(operator)) return { ...unknown, operator: "tpg", permission: "conditional", verifiesPermission: true,
    ticket: "check-fare", source: TPG, instructions: [
      "Bicycles can travel if space allows and other passengers are not obstructed. Remain beside your bike and keep it stable.",
      "Check the bicycle fare for your route; Zone 10 normally requires a reduced-fare ticket. Tandems, recumbents, trailers and other bulky bikes are excluded.",
    ] };
  return unknown;
}

export function busCarriageLabel(rule: BusCarriage): string {
  return rule.permission === "conditional" ? "Bikes conditional · check this departure"
    : rule.permission === "not-allowed" ? "Bicycles not permitted" : "Bicycle rules unverified";
}

export function transitAllowed(leg: TransitLeg, preference: BusPreference): boolean {
  const rule = busCarriage(leg);
  if (!isBus(leg)) return rule?.permission !== "not-allowed";
  if (!rule) return true;
  return preference !== "no-buses" && rule.permission !== "not-allowed"
    && (rule.permission === "conditional" || preference === "include-unknown");
}

export function busJourneySummary(legs: TransitLeg[]): string | null {
  const rules = legs.filter(leg => leg.bicycleOnBoard !== false).map(busCarriage).filter((rule): rule is BusCarriage => !!rule);
  if (!rules.length) return null;
  return rules.some(rule => rule.permission === "unknown") ? "Includes a bus with unverified bicycle rules"
    : "Bus bicycle rules found · check departure, reservation and space";
}

export function busExclusions(legs: Iterable<TransitLeg>, preference: BusPreference) {
  const result = { prohibited: 0, unknown: 0, preference: 0 }, seen = new Set<string>();
  for (const leg of legs) {
    const rule = busCarriage(leg);
    if (!rule || transitAllowed(leg, preference)) continue;
    // Pass-stop exit prefixes are one departure, not several rejected buses.
    const key = JSON.stringify([leg.fromId, leg.departure, leg.operator, leg.service, leg.serviceName]);
    if (seen.has(key)) continue;
    seen.add(key);
    if (rule.permission === "not-allowed") result.prohibited++;
    else if (preference === "no-buses") result.preference++;
    else result.unknown++;
  }
  return result;
}
