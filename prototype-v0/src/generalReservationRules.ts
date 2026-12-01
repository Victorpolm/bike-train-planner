import { domesticSwissLeg, replacementService } from "./transitScope.ts";
import { normalizeCode, operatorCode } from "./normalization.ts";
import { sbbIcReservation } from "./operatorBicycleRules.ts";
import { swissDateTimeInput } from "./departure.ts";
import type { TransitLeg } from "./routing.ts";

const source = { title: "Swiss general bicycle-reservation rules", checked: "2026-11-11",
  url: "https://www.sbb.ch/en/travel-information/individual-needs/travelling-with-bikes/carriage-bikes-train.html" };
const tmrSource = { title: "TMR Entremont bicycle reservations", checked: "2026-11-11", url: "https://www.tmrsa.ch/bus-entremont/" };
const buses = new Set(["B", "BUS", "NFB", "TROLLEYBUS", "COACH"]);
const modes = new Set([...buses, "IC", "IR", "RE", "R", "S", "EC", "ICE", "RJX", "PE", "M", "METRO", "T", "TRAM", "BAT", "SHIP", "BOAT", "WATER", "FERRY", "FUN", "FUNICULAR", "CABLEWAY", "CABLECAR"]);
const entremontLines = new Set(["210", "241", "242", "243", "251", "252", "253", "271", "272", "273"]);
export type GeneralReservationRule = { reservation: "required" | "not-required" | "unknown";
  basis: "calendar" | "operator-exception" | "seasonal-check" | "default"; source: typeof source; explanation: string };

/** User-selected reservation default for domestic Swiss services. This is an
 * attributed policy inference, never a claim that an API/index proved absence.
 * Exact API conditions and reviewed operator rules take precedence at the caller.
 */
export function generalBicycleReservation(leg: TransitLeg, permission: string): GeneralReservationRule | null {
  if (permission === "prohibited" || leg.mode !== "transit" || !domesticSwissLeg(leg) || replacementService(leg)
    || !leg.departure || !leg.arrival || !Number.isFinite(+leg.departure) || !Number.isFinite(+leg.arrival) || +leg.arrival <= +leg.departure) return null;
  const category=normalizeCode(leg.category), operator=operatorCode(leg.operator);
  if (!modes.has(category)) return null;
  const day=swissDateTimeInput(leg.departure).slice(0,10);
  if (["IC", "EC", "ICE", "RJX"].includes(category)) {
    const reservation=sbbIcReservation(leg);
    return {reservation,basis:"calendar",source,explanation:reservation==="unknown"
      ? "The IC line or international corridor could not be established. Its year-round exception must be checked before using a seasonal exemption."
      : reservation==="required" ? "The Swiss IC/international-train calendar requires a bicycle reservation for this service and travel date."
      : "No bicycle reservation is required under the Swiss IC calendar for this line and travel date. The API supplies no usable reservation verdict; the published rule fills the gap."};
  }
  if (buses.has(category)) {
    const line=normalizeCode(leg.service).replace(/^(?:BUS|B)\s*/,"").replace(/^12\./,"");
    if (["TMR", "TMR AUTO", "TMR-AUTO"].includes(operator) && entremontLines.has(line)) {
      if (day>="2026-04-01" && day<="2026-10-31") return {reservation:"required",basis:"operator-exception",source:tmrSource,
        explanation:"TMR publishes a bicycle-reservation requirement for its Entremont bus network from 1 April through 31 October 2026. This does not establish that bicycle carriage is available on every line or date."};
      if (!day.startsWith("2026-")) return {reservation:"unknown",basis:"seasonal-check",source:tmrSource,
        explanation:"This TMR seasonal exception has only been reviewed for 2026. Check the dated service before applying the general reservation default."};
    }
    // The PostBus season alone identifies neither a tourist route nor a
    // reservation requirement. Exact service/HRDF requirements are applied by
    // the caller; unresolved reservation wording still blocks this default.
  }
  return {reservation:"not-required",basis:"default",source,
    explanation:"No bicycle reservation is required under the Swiss general-rule fallback: no applicable reservation requirement or unresolved reservation-specific condition was identified. This is a rule-based conclusion, not an API-confirmed exemption. Bicycle acceptance and available space must be checked separately."};
}
