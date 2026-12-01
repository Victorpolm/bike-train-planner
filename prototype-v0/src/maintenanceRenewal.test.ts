import assert from "node:assert/strict";
import { it } from "node:test";
import { carriageForLeg } from "./bicycleCarriage.ts";
import { bicyclePermission } from "./bicyclePermission.ts";
import { fareSummary } from "./fares.ts";
import { publishedRouteFare } from "./fareCatalog.ts";
import { publishedZvvZoneRates } from "./zvvFareEditions.ts";
import { knownPrice,priceConditions } from "./priced.ts";
import { groupMonitoredSources,MONITORED_ASSERTIONS,MONITORED_SOURCES,monitoredHealth } from "./monitoredSources.ts";
import { DEFAULT_BICYCLE } from "./travelProfile.ts";
import { operatorIdentity } from "./operatorIdentity.ts";
import type { TransitLeg } from "./routing.ts";

function leg(day="2026-12-14",patch:Partial<TransitLeg>={}):TransitLeg{return {
  mode:"transit",operator:"AAGS",category:"B",service:"B 507",from:"Swiss origin",to:"Swiss destination",fromId:"8503000",toId:"8507000",
  departure:new Date(day+"T10:00:00+01:00"),arrival:new Date(day+"T10:15:00+01:00"),departurePlatform:null,arrivalPlatform:null,serviceName:null,direction:null,...patch,
};}
it("keeps renewed permissions and hard bans across 12 December, without renewing undefined peak periods",()=>{
  for(const day of ["2026-12-12","2026-12-13","2027-02-26"]){
    assert.equal(bicyclePermission(leg(day)),"confirmed");
    assert.equal(bicyclePermission(leg(day,{service:"B 505"})),"prohibited");
    assert.equal(bicyclePermission(leg(day,{operator:"TPF"})),"uncertain");
    assert.equal(bicyclePermission(leg(day,{operator:"VBZ",service:"B 31"})),"confirmed");
  }
  assert.equal(bicyclePermission(leg("2027-02-27")),"uncertain");
  const peak=leg("2026-12-14",{operator:"BERNMOBIL",departure:new Date("2026-12-14T07:30:00+01:00"),arrival:new Date("2026-12-14T07:45:00+01:00")});
  assert.equal(bicyclePermission(peak),"prohibited");
});
it("uses the published 2027 Ticino holidays only for FART, and keeps independent operator luggage evidence",()=>{
  const peak=(operator:string,service:string,day="2027-01-06")=>leg(day,{operator,service,category:operator==="FLP"?"S":"B",
    departure:new Date(day+"T07:00:00+01:00"),arrival:new Date(day+"T07:15:00+01:00")});
  assert.equal(bicyclePermission(peak("FART","B 1")),"confirmed");
  assert.equal(bicyclePermission(peak("FART","B 1","2027-01-07")),"prohibited");
  assert.equal(bicyclePermission(peak("FLP","S60")),"prohibited");
  const bag={bicycle:{...DEFAULT_BICYCLE,carriage:"bagged" as const}};
  assert.equal(bicyclePermission(peak("FLP","S60"),bag),"confirmed");
  assert.equal(bicyclePermission(leg("2026-12-13",{operator:"SBB",category:"IR",service:"IR35"}),bag),"uncertain","Unrenewed national type exception remains unknown");
});
it("keeps BLS bus and boat peak restrictions uncertain while no reservation remains a separate fact",()=>{
  for(const category of ["B","SHIP"]){const result=carriageForLeg(leg(undefined,{operator:"BLS",category}));
    assert.equal(result.permission,"uncertain");assert.equal(result.bikeReservation,"not-required");}
  assert.equal(bicyclePermission(leg(undefined,{operator:"BLS",category:"RE",service:"RE1"})),"confirmed");
});
it("retains the unrenewed tariff/route boundary despite verified new rates and refreshed carriage rules",()=>{
  const future=leg("2026-12-13",{operator:"SBB",category:"IR",service:"IR35",fromId:"8503000",toId:"8503504"});
  assert.equal(publishedRouteFare([future]),null);
  assert.equal(fareSummary([future],{passenger:"full",annualBikePass:true}).bikeChf,null);
  assert.equal(bicyclePermission(leg("2026-12-13",{operator:"TPG",category:"T",service:"12"})),"uncertain");
  assert.deepEqual(publishedZvvZoneRates("2026-12-12")?.rates[2],[4.7,3.3]);
  assert.deepEqual(publishedZvvZoneRates("2026-12-13")?.rates[2],[4.8,3.4]);
  assert.deepEqual(publishedZvvZoneRates("2026-12-13")?.rates[8],[18.4,9.2]);
  assert.equal(publishedZvvZoneRates("2030-01-01"),null);
  const label=priceConditions(knownPrice(4.8,"Single ticket",{title:"Reviewed table",url:"https://example.org",checked:"2026-11-28",validThrough:"2027-02-26"}));
  assert.match(label,/Reviewed fare coverage through/);assert.doesNotMatch(label,/Tariff valid through/);
});
it("keeps the actual identity change and retirement on their published dates",()=>{
  for(const key of ["OJP:883","ch:1:sboid:100682"]){
    assert.equal(operatorIdentity(key,"2026-12-12")?.abbreviation,"BSU");
    assert.equal(operatorIdentity(key,"2026-12-13")?.abbreviation,"BSGU");
  }
  assert.equal(operatorIdentity("OJP:894","2026-12-12")?.abbreviation,"BGU");
  assert.equal(operatorIdentity("OJP:894","2026-12-13"),null);
});
it("preserves dependencies sharing a source URL and exposes unresolved boundaries instead of a false green check",()=>{
  const first=MONITORED_ASSERTIONS.find(s=>s.id==="bike-coverage")!;
  const grouped=groupMonitoredSources([first,{...first,id:"narrower-scope",validThrough:"2026-12-01",reviewBy:"2026-11-01",consumers:["src/nationalBicycleRules.ts"]}]);
  assert.equal(grouped.length,1);assert.equal(grouped[0].assertions.length,2);
  assert.equal(grouped[0].validThrough,"2026-12-01");assert.equal(grouped[0].reviewBy,"2026-11-01");
  assert.ok(grouped[0].consumers?.includes("src/nationalBicycleRules.ts"));
  assert.equal(new Set(MONITORED_SOURCES.map(s=>s.url)).size,MONITORED_SOURCES.length);
  const state=monitoredHealth(new Date("2026-11-28T12:00:00Z"));
  assert.equal(state.find(x=>x.source.id==="operator-bernmobil")?.state,"current");
  assert.equal(state.find(x=>x.source.id==="t600")?.state,"review-due");
  assert.ok(MONITORED_ASSERTIONS.some(x=>x.id==="official-stop-index"));
  assert.ok(MONITORED_ASSERTIONS.some(x=>x.id==="sbb-carriage"&&x.runtimeBounded===false));
});
it("tracks both IC 900-family proofs through their reviewed 2026 timetable boundary",()=>{
  for(const id of ["sbb-ic900-allocation-2026","sbb-ic900-corridor-2026"]){
    const assertion=MONITORED_ASSERTIONS.find(source=>source.id===id)!;
    assert.ok(assertion);assert.equal(assertion.checked,"2026-11-29");assert.equal(assertion.reviewedAt,"2026-11-29");
    assert.equal(assertion.validFrom,"2025-12-14");assert.equal(assertion.validThrough,"2026-12-12");
    assert.equal(assertion.reviewBy,"2026-12-11");assert.equal(assertion.format,"pdf");
    assert.equal(assertion.runtimeBounded,true);assert.deepEqual(assertion.consumers,["src/operatorBicycleRules.ts"]);
    const state=(instant:string)=>monitoredHealth(new Date(instant)).find(row=>row.source.id===id)!;
    assert.equal(state("2026-12-11T12:00:00Z").state,"review-due");
    assert.equal(state("2026-12-12T22:59:59Z").urgency,"critical");
    assert.equal(state("2026-12-12T23:00:00Z").state,"expired","13 December in Switzerland");
    assert.equal(state("2027-01-01T12:00:00Z").source.validThrough,"2026-12-12");
  }
  assert.deepEqual(MONITORED_ASSERTIONS.find(source=>source.id==="sbb-ic900-allocation-2026")!.dependencies,
    ["sbb-ic900-corridor-2026","sbb-carriage"]);
});
