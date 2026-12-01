import type { TransitLeg } from "./routing.ts";

export type StopIdentity = { ref: string; stationId: string; source: string; edition: string };
export type StopIdentities = { departure?: StopIdentity; arrival?: StopIdentity };
const officialSource = "https://opentransportdata.swiss/en/cookbook/timetable-cookbook/gtfs/";
export function swissStopId(leg: TransitLeg, end: "arrival" | "departure"): string | null {
  const id = end === "arrival" ? leg.toId : leg.fromId;
  const ref = (end === "arrival" ? leg.ojp?.toRef : leg.ojp?.fromRef) ?? id;
  const identity = leg.stopIdentities?.[end];
  if (identity && identity.ref === ref && identity.source === officialSource && identity.edition) {
    if (/^\d{7}$/.test(id ?? "") && id !== identity.stationId) return null;
    return /^85\d{5}$/.test(identity.stationId) ? identity.stationId : null;
  }
  if (/^85\d{5}$/.test(id ?? "")) return id!;
  const endpoint = end === "arrival" ? leg.stationArrival : leg.stationDeparture;
  // Legacy saved journeys retain the official alias, independently of a later
  // platform/date change. Both provider and graph references must still match.
  let key: unknown;
  try { key = endpoint && JSON.parse(endpoint.key); } catch { return null; }
  return endpoint && (["matched", "station"].includes(endpoint.status) || endpoint.stationIdentityVerified === true && endpoint.status !== "unavailable")
    && Array.isArray(key) && key[0] === ref && key[1] === (id ?? "")
    && /^85\d{5}$/.test(endpoint.stationId ?? "") ? endpoint.stationId! : null;
}
export const domesticSwissLeg = (leg: TransitLeg) => !!swissStopId(leg, "departure") && !!swissStopId(leg, "arrival");
export const replacementService = (leg: TransitLeg) => ["EV", "SEV"].includes((leg.category ?? "").toUpperCase())
  || /replacement|ersatz|remplacement/i.test(`${leg.service} ${leg.serviceName ?? ""}`);
