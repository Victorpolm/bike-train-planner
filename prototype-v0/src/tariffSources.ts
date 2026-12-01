import type { PriceSource } from "./priced.ts";
export type MonitoredTariff = PriceSource & {
  id: string; validFrom: string; validThrough: string; reviewBy: string; format: "html" | "pdf" | "json"; scope: string;
  /** validFrom/validThrough remain local usable-evidence bounds for compatibility.
   * Only these separate fields describe an actual publisher effective period. */
  publishedEffectiveFrom?: string; publishedValidThrough?: string;
  boundaryKind?: "operational-review" | "edition-review" | "dataset-period" | "review-only";
  reviewedAt?: string; reviewNote?: string; consumers?: string[]; dependencies?: string[];
  /** False means the monitor exposes a legacy rule without a runtime upper-date gate. */
  runtimeBounded?: boolean;
};
/** Coverage cutoffs are local reviewed-data boundaries, not claims that the publisher ends a product. */
export const PRICE_SOURCES: MonitoredTariff[] = [
  {id:"zvv",title:"ZVV published single tickets",url:"https://www.zvv.ch/de/abos-und-tickets/tickets/einzelbillette.html",checked:"2026-09-27",validFrom:"2025-12-14",validThrough:"2026-12-12",reviewBy:"2026-11-12",format:"html",scope:"Reviewed rail corridors and 2nd-class zone fares"},
  {id:"zpass",title:"Z-Pass A-Welle–ZVV single tickets",url:"https://www.zvv.ch/de/abos-und-tickets/weitere-angebote/tarifverbund-z-pass/abo-und-billette.html",checked:"2026-09-27",validFrom:"2025-12-14",validThrough:"2026-12-12",reviewBy:"2026-11-12",format:"html",scope:"Reviewed A-Welle/ZVV rail corridors"},
  {id:"bike-day",title:"SBB Bike Day Pass",url:"https://www.sbb.ch/en/offers/bike-day-pass",checked:"2026-11-28",validFrom:"2026-01-01",validThrough:"2027-12-11",reviewBy:"2026-12-11",format:"html",scope:"CHF 15 through 2026-12-12, CHF 16 from 2026-12-13; operator/network acceptance is a separate dependency",publishedEffectiveFrom:"2026-12-13",reviewedAt:"2026-11-28",boundaryKind:"edition-review",dependencies:["bike-coverage"],reviewNote:"Price announcement reconfirmed; this does not renew the participating-operator dataset."},
  {id:"t600",title:"Alliance SwissPass T600",url:"https://www.allianceswisspass.ch/de/asp/Downloads?download=2666",checked:"2026-10-11",validFrom:"2026-06-01",validThrough:"2026-12-12",reviewBy:"2026-11-12",format:"pdf",scope:"Child bicycle concessions; reservations; luggage; review at timetable change"},
  {id:"bike-coverage",title:"T600 participating operators",url:"https://www.allianceswisspass.ch/awbf",checked:"2026-10-11",validFrom:"2026-06-01",validThrough:"2026-12-12",reviewBy:"2026-11-12",format:"pdf",scope:"Bicycle-pass operator acceptance; never vehicle capacity"},
  {id:"unireso",title:"unireso Zone 10 published fares",url:"https://www.unireso.com/titres-de-transport/",checked:"2026-10-11",validFrom:"2026-10-11",validThrough:"2026-12-12",reviewBy:"2026-11-12",format:"html",scope:"60-minute 2nd-class ticket on reviewed TPG lines 1, 10, 12, 14, 15 and 18; route and operator scope required"},
  {id:"unireso-rules",title:"unireso T651.11, June 2026",url:"https://www.unireso.com/wp-content/uploads/2026/06/CGV-unireso-Juin-2026-1.pdf",checked:"2026-10-11",validFrom:"2026-06-01",validThrough:"2026-12-12",reviewBy:"2026-11-12",format:"pdf",scope:"Passenger/child/GA and national bicycle-pass acceptance in Zone 10; operator bans remain separate"},
  {id:"zvv-next",title:"ZVV single-ticket rates from 13 December 2026",url:"https://www.zvv.ch/content/dam/markt/tarif-und-fahrausweiskontrolle/verbundtarif/2027/Preise%20ab%2013.12.2026.pdf",checked:"2026-11-28",validFrom:"2026-12-13",validThrough:"2027-02-26",reviewBy:"2026-12-11",format:"pdf",scope:"Verified 2nd-class 2–8-zone rates; activation for a route still needs a reviewed zone/corridor mapping",publishedEffectiveFrom:"2026-12-13",reviewedAt:"2026-11-28",boundaryKind:"edition-review",dependencies:["zvv-corridors"],reviewNote:"Published start date; no publisher end date asserted. Existing 12 December corridor boundary is retained."},
];
export const tariffSource = (id:string) => PRICE_SOURCES.find(s=>s.id===id)!;
export function tariffHealth(on=new Date(), warningDays=60, sources=PRICE_SOURCES) {
  const day=new Intl.DateTimeFormat("en-CA",{timeZone:"Europe/Zurich"}).format(on);
  return sources.map(source=>{
    const daysRemaining=Math.round((Date.parse(source.validThrough)-Date.parse(day))/86400000);
    const state=day>source.validThrough?"expired":day>=source.reviewBy||daysRemaining<=warningDays?"review-due":"current";
    const urgency=daysRemaining<0?"expired":daysRemaining<=7?"critical":daysRemaining<=14?"urgent":daysRemaining<=30?"soon":state==="review-due"?"review":"current";
    return {source,state,daysRemaining,urgency};
  });
}
