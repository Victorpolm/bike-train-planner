import assert from "node:assert/strict";
import { it } from "node:test";
import fixture from "./fixtures/zurich-echandens-2026-11-11.json" with { type: "json" };
import { carriageForLeg, interpretBicycleAttributes, withTripInfoRule } from "./bicycleCarriage.ts";
import { bicycleStatus } from "./bicycleStatus.ts";
import { generalBicycleReservation } from "./generalReservationRules.ts";
import { searchSections } from "./searchTimetable.ts";
import { transitLegsFromSections } from "./itinerary.ts";
import { addOjpConnections, OjpClient } from "./ojpClient.ts";
import { emptyNetwork } from "./model.ts";
import { StationTransferClient } from "./stationTransferClient.ts";
import { handleStationTransfers } from "../server/stationTransferHandler.ts";
import { applyRealtimeService } from "./realtimeService.ts";
import type { TransitLeg } from "./routing.ts";
import type { OjpConnections, OjpDetails } from "./ojp.ts";

const attr=(code:string,text="")=>({code,text,scope:"service" as const});
function leg(patch:Partial<TransitLeg>={},day="2026-11-11"):TransitLeg {
  const l:TransitLeg={mode:"transit",from:"Zürich HB",to:"Renens VD",fromId:"8503000",toId:"8501118",operator:"SBB",category:"IC",service:"IC5",
    departure:new Date(`${day}T12:00:00Z`),arrival:new Date(`${day}T14:00:00Z`),serviceName:null,direction:null,departurePlatform:null,arrivalPlatform:null,...patch};
  l.bicycleEvidence={permission:"allowed",fromId:l.fromId!,toId:l.toId!,departure:l.departure!.toISOString(),service:l.service,operator:l.operator??null,
    conditions:[],source:{title:"Constructed API unknown",url:"https://example.test",checked:"2026-11-11"},prerequisites:{bikeTicket:"unknown",bikeReservation:"unknown"}};
  return l;
}
it("golden Zürich–Echandens public response resolves IC5, R1 and B702 independently of API reservation flags",()=>{
  const legs=searchSections(fixture.search.response,fixture.search.checked).map(transitLegsFromSections)[0].filter(l=>l.mode==="transit");
  assert.deepEqual(legs.map(l=>l.service),["IC 5","R 1","B 702"]);
  for(const l of legs){
    assert.equal(carriageForLeg(l).bikeReservation,"not-required",l.service);
    delete l.bicycleEvidence!.prerequisites!.reservationUnspecified;
    assert.equal(carriageForLeg(l).bikeReservation,"not-required",`legacy unknown ${l.service}`);
    l.bicycleEvidence=withTripInfoRule(l.bicycleEvidence!,interpretBicycleAttributes([]),fixture.search.checked);
    assert.equal(carriageForLeg(l).bikeReservation,"not-required",`empty refresh ${l.service}`);
  }
  const bus=legs[2];assert.equal(carriageForLeg(bus).permission,"uncertain","MBC's unspecified peak hours are not assumed away");
  assert.equal(bicycleStatus(bus).reason,"peak-hours-unpublished");
  assert.match(bicycleStatus(bus).reservation,/If bicycle carriage is permitted: no reservation required/);
  assert.equal(bicycleStatus(bus).title,"Bicycle carriage depends on peak hours");
  assert.match(bicycleStatus(bus).carriageNotice!,/If bicycle carriage is permitted: no reservation required/);
  assert.equal(bicycleStatus(bus).reservationApplicability,"conditional");
  assert.equal(bicycleStatus(bus).icon,"unverified","The reservation summary does not confirm carriage permission");
  for(const [attributes,expected] of [[[attr("A__VR")],"applicable"],[[attr("A__VN")],"not-applicable"]] as const){
    const restricted={...bus,bicycleEvidence:withTripInfoRule(bus.bicycleEvidence!,interpretBicycleAttributes([...attributes]),fixture.search.checked)};
    if(attributes[0].code==="A__VN") assert.equal(bicycleStatus(restricted).carriageNotice,null);
    assert.equal(bicycleStatus(restricted).reservationApplicability,expected);
    assert.doesNotMatch(bicycleStatus(restricted).title,/No reservation required/);
  }
  bus.bicycleEvidence!.permission="allowed";assert.equal(carriageForLeg(bus).permission,"confirmed");
  assert.match(bicycleStatus(bus).title,/No reservation required.*available space/);
});
it("golden OJP response resolves every permitted Swiss leg after real station hydration and selected-service refresh",async()=>{
  const n=emptyNetwork();addOjpConnections(n,fixture.ojp.response as OjpConnections);
  await new StationTransferClient((input,init)=>handleStationTransfers(new Request(new URL(String(input),"https://app.test"),init))).hydrate(n,new AbortController().signal);
  let services=0;
  for(const {leg:l} of n.edges.values())if(l.mode==="transit"){
    services++;assert.equal(carriageForLeg(l).permission,"confirmed",l.service);assert.equal(carriageForLeg(l).bikeReservation,"not-required",l.service);
    const detail=fixture.ojp.details.find(d=>d.body.journeyRef===l.ojp?.journeyRef);
    if(detail)assert.equal(carriageForLeg(applyRealtimeService(l,detail.response as OjpDetails)).bikeReservation,"not-required");
  }
  assert.ok(services>=10);
});
it("applies the IC calendar when API reservation is unknown or lacks an absence flag",()=>{
  for(const service of ["IC2","IC21","IC5","IC51"]){
    for(const [day,reservation] of [["2026-03-20","not-required"],["2026-03-21","required"],["2026-10-31","required"],["2026-11-01","not-required"],["2026-11-11","not-required"]])
      assert.equal(carriageForLeg(leg({service},day)).bikeReservation,reservation,`${service} ${day}`);
  }
  for(const [day,reservation] of [["2026-04-01","not-required"],["2026-04-02","required"],["2026-04-06","required"],
    ["2026-05-12","not-required"],["2026-05-13","required"],["2026-05-14","required"],["2026-05-25","required"],
    ["2026-08-01","required"],["2026-08-06","not-required"],["2026-08-07","required"],["2026-08-09","required"],["2026-11-06","not-required"]])
    assert.equal(carriageForLeg(leg({service:"IC1"},day)).bikeReservation,reservation,day);
});
it("keeps international train requirements year-round and never mistakes R1 for IC1",()=>{
  for(const category of ["EC","ICE","RJX"])for(const operator of ["SBB","DB"])
    assert.equal(carriageForLeg(leg({category,operator,service:category+" 1"})).bikeReservation,"required");
  assert.equal(carriageForLeg(leg({operator:"DB",service:"IC 284",to:"Schaffhausen",toId:"8503400"})).bikeReservation,"required");
  assert.equal(carriageForLeg(leg({service:"IC 284"})).bikeReservation,"unknown","Unclassified international corridor remains explicit");
  assert.equal(carriageForLeg(leg({category:"R",service:"R1"},"2026-08-07")).bikeReservation,"not-required");
});
it("prioritizes explicit API requirements/exemptions and preserves conflicts and conditional exceptions",()=>{
  for(const [attributes,reservation] of [[[attr("A__VR")],"required"],[[attr("I", "Bicycles: No reservation required")],"not-required"],
    [[attr("A__VR"),attr("I","Bicycles: No reservation required")],"unknown"],[[attr("I","Bicycles: No reservation required except on Fridays")],"unknown"],
    [[attr("A__VQ")],"not-required"],[[attr("A__VQ","Bicycles: reservation requirement unknown")],"not-required"],
    [[attr("I","Bicycles subject to special conditions")],"not-required"],[[attr("I","Bicycles: reservation requirement unknown")],"not-required"]] as const){
    const l=leg();l.bicycleEvidence=withTripInfoRule(l.bicycleEvidence!,interpretBicycleAttributes([...attributes]),"2026-11-11");
    assert.equal(carriageForLeg(l).bikeReservation,reservation);
  }
  const summer=leg({},"2026-07-03");summer.bicycleEvidence=withTripInfoRule(summer.bicycleEvidence!,interpretBicycleAttributes([attr("I","Bicycles: No reservation required")]),"2026-11-11");
  assert.equal(carriageForLeg(summer).bikeReservation,"not-required");
});
it("uses an attributed general default for permitted Swiss modes without an operator whitelist",()=>{
  for(const category of ["R","S","IR","RE","M","T","B","BAT","FUNICULAR","CABLEWAY"]){
    const l=leg({category,service:category+" 10",operator:"Unreviewed"});
    const result=carriageForLeg(l);assert.equal(result.bikeReservation,"not-required");assert.equal(result.generalReservationRule?.basis,"default");
    assert.equal(bicycleStatus(l).reservationBasis?.label,"General rule");assert.equal(result.capacityAvailability,"unknown");
    l.bicycleEvidence!.permission="unknown";assert.equal(carriageForLeg(l).bikeReservation,"not-required");assert.equal(carriageForLeg(l).permission,"uncertain");
    l.bicycleEvidence!.permission="prohibited";assert.equal(bicycleStatus(l).reservationApplicability,"not-applicable");
  }
  for(const patch of [{toId:"8000001"},{fromId:"ch:1:sloid:unmatched"},{category:"SEV"},{serviceName:"Replacement bus"},{category:null}]){
    const l=leg({operator:"Unreviewed",category:"R",...patch});assert.equal(carriageForLeg(l).bikeReservation,"unknown");
  }
});
it("does not infer a PostBus requirement from the season alone and retains exact overrides",()=>{
  for(const [day,reservation] of [["2026-04-30","not-required"],["2026-05-01","not-required"],["2026-10-31","not-required"],["2026-11-01","not-required"]]){
    const l=leg({operator:"PAG",category:"B",service:"B 182"},day);assert.equal(carriageForLeg(l).bikeReservation,reservation,day);
    l.bicycleEvidence!.prerequisites!.bikeReservation="required";assert.equal(carriageForLeg(l).bikeReservation,"required");
  }
  assert.equal(carriageForLeg(leg({operator:"MBC Auto",category:"B",service:"B 702"})).bikeReservation,"not-required");
});
it("retains the earlier TMR Entremont exception ahead of generic timetable absence",()=>{
  for(const service of ["B 251","B 12.251"]){
    const l=leg({operator:"ojp:835",category:"B",service},"2026-04-15");l.bicycleEvidence!.prerequisites!.conditionsChecked=true;l.bicycleEvidence!.prerequisites!.reservationUnspecified=true;
    assert.equal(carriageForLeg(l).bikeReservation,"required");assert.equal(carriageForLeg(l).generalReservationRule?.basis,"operator-exception");
  }
  assert.equal(generalBicycleReservation(leg({operator:"Other",category:"B",service:"B 251"},"2026-04-15"),"confirmed")?.reservation,"not-required");
  assert.equal(generalBicycleReservation(leg({operator:"TMR AUTO",category:"R",service:"R85"}),"confirmed")?.basis,"default");
});
it("still requests exact API details when a general default provisionally resolves the service",async()=>{
  const n=emptyNetwork(),l=leg({operator:"Unreviewed",category:"M",service:"M1"});
  l.ojp={journeyRef:"test",operatingDay:"2026-11-11",fromRef:l.fromId!,toRef:l.toId!,departure:l.departure!.toISOString(),arrival:l.arrival!.toISOString(),bikeFiltered:true,attributes:[]};
  n.edges.set("leg",{id:"leg",from:l.fromId!,to:l.toId!,leg:l});let calls=0;
  assert.equal(carriageForLeg(l).bikeReservation,"not-required");
  const c=new OjpClient(new AbortController().signal,async()=>{calls++;return Response.json({checked:"2026-11-11",rule:interpretBicycleAttributes([attr("A__VR")])});});
  await c.investigateBicycles(n,()=>true);await c.investigateBicycles(n,()=>true);
  assert.equal(calls,1);assert.equal(carriageForLeg(n.edges.get("leg")!.leg).bikeReservation,"required");
});
