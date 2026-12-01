import { PRICE_SOURCES, tariffHealth, type MonitoredTariff } from "./tariffSources.ts";
import { LOCAL_TRANSPORT_POLICIES, LOCAL_REVIEW_FROM, LOCAL_REVIEW_THROUGH } from "./localTransport.ts";
import { TPG_ZONE_10_LINES } from "./data/tpgZone10.ts";
import { OPERATIONAL_RULE_REVIEWS } from "./operationalRuleReviews.ts";
import { PASSENGER_DAY_PASS_REVIEW } from "./passengerTickets.ts";
import membership from "./bike-membership.json" with { type: "json" };

const operatorReview = (id:string,title:string,url:string,scope:string,consumers:string[]):MonitoredTariff => {
  const review=OPERATIONAL_RULE_REVIEWS[id];
  return {id:"operator-"+id,title,url,scope,consumers,checked:review.reviewedAt,reviewedAt:review.reviewedAt,
    validFrom:review.from,validThrough:review.usableThrough,reviewBy:review.reviewDue,
    format:url.endsWith(".pdf")?"pdf":"html",boundaryKind:"operational-review",runtimeBounded:true,
    reviewNote:review.basis==="evergreen-policy"
      ? "Unchanged undated policy rechecked 28 November; 90-day internal operational horizon, with a pre-change review due 11 December. Not a publisher expiry date."
      : "Existing review boundary retained; successor scope has not been substantiated."};
};
const dependency=(id:string,title:string,url:string,checked:string,from:string,through:string,scope:string,consumers:string[],extra:Partial<MonitoredTariff>={}):MonitoredTariff=>({
  id,title,url,checked,validFrom:from,validThrough:through,reviewBy:"2026-11-28",format:url.endsWith(".pdf")?"pdf":"html",scope,consumers,
  boundaryKind:"edition-review",runtimeBounded:true,...extra,
});

/** Every separately consumed assertion survives URL deduplication. Retrieval
 * never changes reviewed rules, published dates or dependent dataset coverage. */
export const MONITORED_ASSERTIONS: MonitoredTariff[] = [
  ...PRICE_SOURCES.map(source=>({...source,boundaryKind:source.boundaryKind??"edition-review" as const,
    runtimeBounded:true,consumers:source.id==="t600"?["src/bikeEligibility.ts","src/fares.ts"]
      :source.id==="bike-coverage"?["src/fares.ts"]:["src/fareCatalog.ts","src/fares.ts"],
    reviewNote:source.reviewNote??"The 12 December local review boundary is retained pending successor price/rule/network evidence; rechecking the old edition alone does not renew it."})),
  ...LOCAL_TRANSPORT_POLICIES.map(p=>operatorReview(p.id,p.source.title,p.source.url,p.ticket,["src/localTransport.ts","src/bikeEligibility.ts","src/fares.ts"])),
  ...TPG_ZONE_10_LINES.map(line=>({id:"tpg-line-"+line.line,title:"TPG Zone 10 line "+line.line,url:line.source,
    checked:LOCAL_REVIEW_FROM,validFrom:LOCAL_REVIEW_FROM,validThrough:LOCAL_REVIEW_THROUGH,
    reviewBy:line.line==="12"?"2026-10-17":"2026-11-12",format:"html" as const,
    boundaryKind:"edition-review" as const,runtimeBounded:true,consumers:["src/tpgZone10.ts","src/data/tpgZone10.ts"],dependencies:["tpg-stops"],
    scope:"Reviewed stop membership; re-check new stops and branches before extending fare coverage"})),
  dependency("tpg-stops","TPG open stop catalogue metadata","https://opendata.tpg.ch/api/explore/v2.1/catalog/datasets/arrets",LOCAL_REVIEW_FROM,LOCAL_REVIEW_FROM,LOCAL_REVIEW_THROUGH,
    "A change prompts a fresh stop/line join, not an automatic zone assignment",["src/tpgZone10.ts","src/data/tpgZone10.ts"],{format:"json",reviewBy:"2026-11-12"}),
  dependency("tpg-carriage","TPG formal carriage regulations","https://www.tpg.ch/sites/default/files/2024-08/Drt-tpg_adaptations-etat_au_1er_aout_2024.pdf",LOCAL_REVIEW_FROM,LOCAL_REVIEW_FROM,LOCAL_REVIEW_THROUGH,
    "Folded/bagged bicycle and trailer requirements; check the current regulations link for successors",["src/bikeEligibility.ts"],{reviewBy:"2026-11-12",dependencies:["operator-tpg","t600"]}),
  operatorReview("sob-regional","SOB S-Bahn bicycle reservations","https://direkt.sob.ch/themen/einblick/unterwegs-im-zug-mit-gepaeck-velo-oder-kinderwagen","Domestic SOB S-Bahn carriage; no bicycle reservations; subject to space",["src/operatorBicycleRules.ts"]),
  operatorReview("zentralbahn","Zentralbahn bicycle carriage","https://www.zentralbahn.ch/de/planen/im-zug/bequem-reisen-1","Ordinary domestic rail carriage and no bicycle reservations; national ticket coverage remains separate",["src/operatorBicycleRules.ts"]),
  operatorReview("zvv-bicycle","ZVV bicycle carriage","https://www.zvv.ch/en/travelcards-and-tickets/tickets/self-service-bicycle-transport.html","VBZ/VBG/VZO/STBW permission, ABF/BRER and SZU exclusions; dated evidence and network tariff coverage are separate",["src/busCarriage.ts","src/operatorBicycleRules.ts","src/nationalBicycleRules.ts"]),
  {...operatorReview("zvv-bicycle","ZVV legacy hard exclusions","https://www.zvv.ch/en/travelcards-and-tickets/tickets/self-service-bicycle-transport.html","ABF/BRER and the SZU upper-section exclusion are retained without an upper date gate; separately audit these negative rules",["src/busCarriage.ts","src/operatorBicycleRules.ts","src/bikeEligibility.ts"]),id:"zvv-hard-exclusions",runtimeBounded:false},
  operatorReview("flp","FLP S60 bicycle regulations","https://flpsa.ch/index/en/regulation/","Weekday half-hour bans; no public-holiday exception; bagged-bike exception",["src/ticinoBicycleRules.ts","src/bikeEligibility.ts"]),
  {...operatorReview("fart","FART domestic bicycle carriage","https://fartiamo.ch/en/bicycle/","Domestic bus and R70 peak-hour bans; international PE72/RE73 excluded",["src/ticinoBicycleRules.ts"]),dependencies:["ticino-holidays"]},
  operatorReview("rhb","RhB Rail & Bike","https://www.rhb.ch/en/transport/rail-bike/","Ordinary domestic rail; individual reservation inference separate from ten-person group rules and capacity",["src/operatorBicycleRules.ts"]),
  operatorReview("sob-mainline","SOB mainline bicycle carriage","https://unterwegs.sob.ch/de/stories/velotransport","Named mainline permission; reservations also checked against the separate SOB reservation statement",["src/operatorBicycleRules.ts"]),
  operatorReview("bls","BLS bicycle carriage","https://www.bls.ch/en/fahren/fahrgastinformation/velofahrende/velomitnahme","Rail permission; bus/boat peak-hour permission remains uncertain; no reservation is a separate fact",["src/operatorBicycleRules.ts"]),
  ...[
    ["sbb-carriage","SBB bicycle carriage and reservation calendar","https://www.sbb.ch/en/travel-information/individual-needs/travelling-with-bikes/carriage-bikes-train.html","2026-11-01","Legacy ordinary-service permissions and IC seasonal calendar; no encoded upper date","src/operatorBicycleRules.ts"],
    ["postbus-carriage","PostBus bicycle carriage","https://www.postauto.ch/en/travel-and-services/travel-advice-and-reservations/travelling-with-a-bike","2026-11-10","Line and seasonal reservations; generic policy never confirms a dated vehicle; guidance rechecked 28 November","src/busCarriage.ts"],
  ].map(([id,title,url,checked,scope,consumer])=>dependency(id,title,url,checked,checked,"2026-12-12",scope,[consumer],{
    boundaryKind:"review-only",runtimeBounded:false,reviewNote:"Previously unmonitored assumption. This review deadline is not a runtime gate or a publisher expiry date; audit the dependent fallback explicitly."})),
  dependency("sbb-ic900-allocation-2026","SBB 2026 IC 900–909 train designation","https://company.sbb.ch/content/dam/internet/corporate/downloads/de/sbb-als-geschaeftspartner/flotte-unterhalt/onestopshop/Bezeichnung-der-zuege-2026.pdf.sbbdownload.pdf","2026-11-29","2025-12-14","2026-12-12",
    "Page 13 assigns 900–909 to ordinary Genève-Aéroport–Lausanne–Bern–Zürich–Chur IC; explicit dated train identity, reviewed boarded stops and the SBB calendar are all required",["src/operatorBicycleRules.ts"],{
      reviewBy:"2026-12-11",reviewedAt:"2026-11-29",boundaryKind:"dataset-period",publishedEffectiveFrom:"2025-12-14",publishedValidThrough:"2026-12-12",dependencies:["sbb-ic900-corridor-2026","sbb-carriage"],
      reviewNote:"2026 allocation only. No 2027 renewal is established; retrieving either old source again cannot extend the runtime boundary."}),
  dependency("sbb-ic900-corridor-2026","Official 2026 timetable field 900: reviewed IC boarded stops","https://widgets.oev-info.ch/publikation/jahresfpl/900.pdf","2026-11-29","2025-12-14","2026-12-12",
    "IC 903 on page 3 corroborates Zürich HB, Sargans, Landquart and Chur; the fallback accepts only distinct verified station pairs in this reviewed set",["src/operatorBicycleRules.ts"],{
      reviewBy:"2026-12-11",reviewedAt:"2026-11-29",boundaryKind:"dataset-period",publishedEffectiveFrom:"2025-12-14",publishedValidThrough:"2026-12-12",
      reviewNote:"This mutable annual timetable URL must still identify the 2026 edition. A replacement document is a review candidate, not an automatic 2027 renewal."}),
  dependency("sbb-profile","SBB bicycle types and passenger concessions","https://www.sbb.ch/en/help-and-contact/products-services/tickets/switzerland/bikes.html","2026-10-11","2026-10-11","2026-12-12",
    "Bicycle-size, bagged-bike and child exceptions; T600 review gate retained",["src/bikeEligibility.ts"],{dependencies:["t600"]}),
  dependency("national-membership","T600 selected business-number membership",membership.source.url,membership.source.checked,membership.validFrom,membership.validThrough,membership.selection,
    ["src/nationalBicycleRules.ts","src/bike-membership.json"],{format:"pdf",dependencies:["operator-identities","t600"]}),
  dependency("zvv-t600","ZVV T600 bicycle conditions","https://www.zvv.ch/de/allgemeine-seiten/tarif/verbundtarif-und-richtlinien/gepaeck-velo.html","2026-11-02","2026-09-24",membership.validThrough,
    "T600 reservation inference still needs reviewed membership after an operational ZVV rule renewal",["src/nationalBicycleRules.ts"],{dependencies:["national-membership","operator-zvv-bicycle"]}),
  ...[["half-fare","Day Pass for the Half Fare Travelcard","day-pass-for-the-half-fare-travelcard"],
    ["children","Day Pass for Children","day-pass-children"],["friends","Friends Day Pass for Youth","friends-day-pass-youth"]].map(([id,title,slug])=>dependency("passenger-day-"+id,"SBB "+title,"https://www.sbb.ch/en/offers/"+slug,"2026-11-28",PASSENGER_DAY_PASS_REVIEW.from,PASSENGER_DAY_PASS_REVIEW.through,
      "Product prices rechecked; independent passenger GA-area coverage still needs its successor review",["src/passengerTickets.ts"],{
        reviewedAt:"2026-11-28",reviewNote:"Announced 13 December Half Fare day-pass amounts are encoded. Do not infer network renewal from a price."})),
  dependency("ticino-holidays","Canton Ticino public holidays 2026 and 2027","https://www4.ti.ch/dfe/de/uil/legge-lavoro/giorni-festivi-in-ticino-1","2026-11-28","2026-01-01","2027-12-31",
    "Exact published canton holiday dates; only FART has the reviewed holiday exception",["src/ticinoBicycleRules.ts"],{reviewBy:"2027-10-01",boundaryKind:"dataset-period",publishedEffectiveFrom:"2026-01-01",publishedValidThrough:"2027-12-31"}),
  dependency("zvv-corridors","ZVV audited rail corridor and zone mapping","https://www.zvv.ch/content/dam/fahrgastinfo/zonen/zvv-tarifzonen.pdf","2026-09-27","2025-12-14","2026-12-12",
    "Corridor-zone join is date bounded independently of the newly verified December price table",["src/fareCatalog.ts"]),
  dependency("operator-identities","Swiss business-organisation dataset","https://data.opentransportdata.swiss/dataset/business-organisation-v2","2026-11-28","2025-12-14","2027-02-26",
    "Full official CSV refreshed; exact historical and future row dates retained. Internal dataset review horizon never extends a row's publisher validity",["src/operatorIdentity.ts","src/operator-identities.json"],{reviewBy:"2026-12-11",reviewedAt:"2026-11-28",boundaryKind:"review-only",runtimeBounded:false}),
  dependency("hrdf-reservations","Swiss HRDF bicycle-reservation indices 2026 and 2027","https://data.opentransportdata.swiss/dataset/timetable-54-2027-hrdf","2026-11-28","2025-12-14","2027-12-11",
    "Positive-only 2026 and 2027 bundles selected by operating day. Old history retained; 2027 edition 27 November imported with CRC verification",["server/hrdfReservations.ts","server/data/bicycle-reservations.json","server/data/bicycle-reservations-2027.json"],{
      reviewBy:"2026-12-05",reviewedAt:"2026-11-28",boundaryKind:"dataset-period",publishedEffectiveFrom:"2026-12-13",publishedValidThrough:"2027-12-11"}),
  dependency("official-stop-index","Swiss official stop catalogue snapshot","https://data.sbb.ch/api/explore/v2.1/catalog/datasets/dienststellen-gemass-opentransportdataswiss","2026-11-29","2026-11-29","2026-12-29",
    "The source monitor checks metadata. Separately, bounded background JSONL refreshes replace the stop cache after edition/count/hash validation. Edition and retrieval ages must stay below 24 hours; each exact publisher validity and the 30-day service-date window remain separate. Stale data falls back live",["src/stopIndex.ts","src/stopIndexClient.ts","server/stopIndexHandler.ts","server/officialStopRefresh.ts","server/data/official-stops.json"],{
      format:"json",reviewBy:"2026-11-30",boundaryKind:"operational-review",reviewedAt:"2026-11-29"}),
];

export type MonitoredSource = MonitoredTariff & { assertions: MonitoredTariff[] };
export function groupMonitoredSources(assertions:MonitoredTariff[]):MonitoredSource[] {
  const groups=new Map<string,MonitoredTariff[]>();
  for(const assertion of assertions)groups.set(assertion.url,[...(groups.get(assertion.url)??[]),assertion]);
  return [...groups.values()].map(group=>({...group[0],assertions:group,
    validFrom:group.map(s=>s.validFrom).sort().at(-1)!,validThrough:group.map(s=>s.validThrough).sort()[0],
    reviewBy:group.map(s=>s.reviewBy).sort()[0],checked:group.map(s=>s.checked).sort()[0],
    consumers:[...new Set(group.flatMap(s=>s.consumers??[]))],dependencies:[...new Set(group.flatMap(s=>s.dependencies??[]))],
    scope:group.map(s=>s.scope).join(" | "),runtimeBounded:group.every(s=>s.runtimeBounded!==false),
  }));
}
// One retrieval per URL, retaining every assertion and the earliest deadline.
export const MONITORED_SOURCES=groupMonitoredSources(MONITORED_ASSERTIONS);
export const monitoredHealth=(now=new Date())=>tariffHealth(now,60,MONITORED_SOURCES);
