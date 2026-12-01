import assert from "node:assert/strict";
import { it } from "node:test";
import { ticinoBicycleRule } from "./ticinoBicycleRules.ts";
import { bicyclePermission } from "./bicyclePermission.ts";
import { bicycleStatus } from "./bicycleStatus.ts";
import { carriageForLeg, interpretBicycleAttributes, withTripInfoRule } from "./bicycleCarriage.ts";
import { DEFAULT_BICYCLE } from "./travelProfile.ts";
import { DEFAULT_OPTIONS, emptyNetwork, solve } from "./model.ts";
import { solveWaypoints } from "./waypoints.ts";
import type { TransitLeg } from "./routing.ts";

// Constructed golden cases: exact boundary and precedence checks, not captured departures.
const flp = (start="10:00:00", end="10:15:00", day="2026-11-11", patch:Partial<TransitLeg>={}):TransitLeg => ({
  mode:"transit", operator:"OJP:47", category:"S", service:"S60", from:"Lugano FLP", to:"Ponte Tresa",
  fromId:"8505300",toId:"8505309", departure:new Date(`${day}T${start}+01:00`),arrival:new Date(`${day}T${end}+01:00`),
  serviceName:null,direction:null,departurePlatform:null,arrivalPlatform:null,...patch });
const fart = (start="10:00:00",end="10:15:00",day="2026-11-11",patch:Partial<TransitLeg>={}) =>
  flp(start,end,day,{operator:"OJP:49",category:"R",service:"R70",from:"Locarno",to:"Camedo",fromId:"8505400",toId:"8505487",...patch});
function dated(leg:TransitLeg,codes:string[]) {
  return {...leg,bicycleEvidence:withTripInfoRule({permission:"unknown",fromId:leg.fromId!,toId:leg.toId!,departure:leg.departure!.toISOString(),
    service:leg.service,operator:leg.operator,conditions:[],source:{title:"Constructed dated attributes",url:"https://example.test",checked:"2026-11-11"}},
    interpretBicycleAttributes(codes.map(code=>({code,text:"",scope:"service" as const}))),"2026-11-11")};
}
it("enforces FLP's half-hour boundaries throughout the occupied interval",()=>{
  for(const [start,end,expected] of [["06:15:00","06:30:00","confirmed"],["06:29:59","06:30:01","prohibited"],
    ["08:29:59","08:30:01","prohibited"],["08:30:00","08:45:00","confirmed"],["15:59:59","16:00:01","prohibited"],
    ["19:00:00","19:15:00","prohibited"],["19:29:59","19:30:01","prohibited"],["19:30:00","19:45:00","confirmed"],
    ["06:00:00","09:00:00","prohibited"]]) assert.equal(bicyclePermission(flp(start,end)),expected,`${start}–${end}`);
  assert.equal(carriageForLeg(flp()).bikeReservation,"not-required");
  assert.equal(bicyclePermission(flp("06:30:00","06:45:00","2026-11-14")),"confirmed");
  assert.equal(bicyclePermission(flp("06:30:00","06:45:00","2026-12-08")),"prohibited","No published FLP holiday exception");
});
it("uses Swiss local time and checks the next weekday across midnight",()=>{
  const utc=flp("07:00:00","07:15:00",undefined,{departure:new Date("2026-11-11T06:00:00Z"),arrival:new Date("2026-11-11T06:15:00Z")});
  assert.equal(bicyclePermission(utc),"prohibited");
  assert.equal(bicyclePermission(flp("23:50:00","06:45:00","2026-11-15",{arrival:new Date("2026-11-16T06:45:00+01:00")})),"prohibited");
});
it("applies FART domestic bus/R70 windows with the official Ticino holiday exception",()=>{
  for(const patch of [{},{category:"B",service:"311"}]) {
    for(const [start,end,expected] of [["05:45:00","06:00:00","confirmed"],["05:59:59","06:00:01","prohibited"],
      ["07:59:59","08:00:01","prohibited"],["08:00:00","08:15:00","confirmed"],["15:59:59","16:00:01","prohibited"],
      ["18:59:59","19:00:01","prohibited"],["19:00:00","19:15:00","confirmed"]]) assert.equal(bicyclePermission(fart(start,end,undefined,patch)),expected);
    for(const day of ["2026-11-14","2026-11-15","2026-12-08"])assert.equal(bicyclePermission(fart("07:00:00","07:15:00",day,patch)),"confirmed");
    assert.equal(carriageForLeg(fart("10:00:00","10:15:00",undefined,patch)).bikeReservation,"not-required","Reviewed policy inference is separate from carriage permission");
  }
});
it("never lets bicycle equipment or reservations override a hard operator ban",()=>{
  for(const leg of [flp("07:00:00","07:15:00"),fart("07:00:00","07:15:00")]) {
    for(const codes of [["A__VH"],["A__VR"],["A__VH","A__VR"]]) {
      const evidence=dated(leg,codes),status=bicycleStatus(evidence);
      assert.equal(bicyclePermission(evidence),"prohibited"); assert.equal(status.reservationApplicability,"not-applicable");
      assert.equal(status.reservationBasis,null); assert.equal(status.reason,"peak-prohibited");
      assert.match(status.explanation,/Monday–Friday/);
      assert.doesNotMatch(status.explanation,/reservation/i);
    }
  }
  assert.equal(bicyclePermission(dated(flp(),["A__VN"])),"prohibited");
  assert.equal(carriageForLeg(dated(flp(),["A__VR"])).bikeReservation,"required");
});
it("honors FLP's bagged-luggage exception without extending it to FART or an explicit luggage ban",()=>{
  const profile={bicycle:{...DEFAULT_BICYCLE,carriage:"bagged" as const}};
  const peak=flp("07:00:00","07:15:00");
  assert.equal(bicyclePermission(peak,profile),"confirmed");
  assert.equal(carriageForLeg(peak,profile).bikeReservation,"not-required");
  assert.equal(bicyclePermission(dated(peak,["A__VN"]),profile),"uncertain");
  assert.equal(bicyclePermission(fart("07:00:00","07:15:00"),profile),"prohibited");
});
it("keeps unreviewed dates, services, foreign endpoints and replacement modes outside the policy",()=>{
  for(const leg of [flp(undefined,undefined,"2026-11-10"),flp(undefined,undefined,"2027-02-27"),flp(undefined,undefined,undefined,{arrival:new Date("invalid")})]) {
    assert.equal(ticinoBicycleRule(leg)?.reason,"rule-expired");assert.equal(bicyclePermission(leg),"uncertain");
  }
  for(const patch of [{operator:"Unreviewed"},{service:"S90"},{category:"EV"},{serviceName:"Replacement bus"},{toId:"8300001"}]) assert.equal(ticinoBicycleRule(flp(undefined,undefined,undefined,patch)),null);
  for(const patch of [{category:"PE",service:"PE72"},{category:"RE",service:"RE73"},{service:"R71"},{toId:"8300001"}]) assert.equal(ticinoBicycleRule(fart(undefined,undefined,undefined,patch)),null);
  assert.equal(bicycleStatus(flp(undefined,undefined,"2027-02-27")).reason,"rule-expired");
});
it("retains Zürich S-Bahn peak conditions as uncertainty rather than a blanket ban",()=>{
  const leg=flp("07:00:00","07:15:00",undefined,{operator:"SBB",category:"S",service:"S5",from:"Zürich HB",to:"Jona",fromId:"8503000",toId:"8503111"});
  assert.equal(bicyclePermission(leg),"uncertain");assert.equal(bicycleStatus(leg).reason,"peak-conditional");
  assert.equal(bicyclePermission(dated(leg,["A__VH"])),"confirmed");
  assert.equal(bicyclePermission(dated(leg,["A__VN"])),"prohibited");
});
it("golden journey: excludes the peak service before ranking in both solvers and retains comparison scope",()=>{
  const origin={label:"Lugano FLP",stopId:"8505300",lat:46.005,lon:8.946},destination={label:"Ponte Tresa",stopId:"8505309",lat:45.969,lon:8.858};
  const network=emptyNetwork();for(const p of [origin,destination])network.stops.set(p.stopId,{...p,id:p.stopId,name:p.label});
  for(const [id,leg] of [["peak",dated(flp("07:00:00","07:15:00"),["A__VH","A__VR"])],["later",flp("08:30:00","08:45:00")]] as const)network.edges.set(id,{id,from:leg.fromId!,to:leg.toId!,leg});
  const start=new Date("2026-11-11T06:50:00+01:00");
  for(const bicycleScope of ["confirmed","allow-uncertain","all-transit"] as const){
    const options={...DEFAULT_OPTIONS,maxBikeMinutes:0,maxAccessMinutes:0,maxEgressMinutes:0,maxIntermediateMinutes:0,bicycleScope};
    for(const result of [solve(network,origin,destination,start,options,"baseline"),solveWaypoints(network,[origin,destination],start,options,"baseline")]){
      assert.ok(result.journeys.length>0);
      const departures=result.journeys.map(j=>j.transitLegs.find(l=>l.mode==="transit")!.departure!.getTime());
      assert.equal(Math.min(...departures),new Date(`2026-11-11T${bicycleScope==="all-transit"?"07:00:00":"08:30:00"}+01:00`).getTime());
    }
  }
});
