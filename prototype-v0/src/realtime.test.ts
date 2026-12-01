import assert from "node:assert/strict";
import { it } from "node:test";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { parseOjpConnections, parseOjpDetails, ojpTripInfoRequest, ojpTripRequest, type OjpReference } from "./ojp.ts";
import { arrivalTime, departureTime, departureTiming, arrivalTiming, failedRealtimeRefresh, effectivePlatform, realtimeKey, realtimeStale, type TransitRealtime } from "./realtime.ts";
import { realtimeJourney } from "./realtimeJourney.ts";
import { applyRealtimeService } from "./realtimeService.ts";
import { addOjpConnections } from "./ojpClient.ts";
import { carriageForLeg } from "./bicycleCarriage.ts";
import { journeyDataReport } from "./journeyDataQuality.ts";
import { DEFAULT_FARE_PROFILE } from "./fares.ts";
import { DEFAULT_OPTIONS, emptyNetwork, solve } from "./model.ts";
import { solveWaypoints } from "./waypoints.ts";
import { boardingCheck } from "./transferTimes.ts";
import { createOjpHandler as quotaAwarecreateOjpHandler } from "../server/ojpHandler.ts";
const createOjpHandler = (...args: Parameters<typeof quotaAwarecreateOjpHandler>) => quotaAwarecreateOjpHandler(args[0], args[1], args[2], async () => {});
import type { TransitLeg } from "./routing.ts";
const stamp = "2026-10-09T08:00:00.000Z", time = (m: number) => new Date(Date.parse(stamp) + m * 60_000);
const ref: OjpReference = { journeyRef: "dated", operatingDay: "2026-10-09", fromRef: "A", toRef: "B", departure: time(10).toISOString(), arrival: time(30).toISOString(), fromOrder: 1, toOrder: 2, bikeFiltered: false, attributes: [] };
const xml = (options = "", departure = time(15).toISOString(), arrival = time(35).toISOString(), call = "") => `<OJP><OJPResponse><ServiceDelivery><OJPTripInfoDelivery><ResponseTimestamp>${stamp}</ResponseTimestamp><TripInfoResult><Service><JourneyRef>dated</JourneyRef><OperatingDayRef>2026-10-09</OperatingDayRef>${options}</Service><OnwardCall><Order>1</Order><StopPointRef>A</StopPointRef><PlannedQuay><Text>1</Text></PlannedQuay><EstimatedQuay><Text>4</Text></EstimatedQuay><ServiceDeparture><TimetabledTime>${ref.departure}</TimetabledTime>${departure ? `<EstimatedTime>${departure}</EstimatedTime>` : ""}</ServiceDeparture>${call}</OnwardCall><OnwardCall><Order>2</Order><StopPointRef>B</StopPointRef><ServiceArrival><TimetabledTime>${ref.arrival}</TimetabledTime>${arrival ? `<EstimatedTime>${arrival}</EstimatedTime>` : ""}</ServiceArrival></OnwardCall></TripInfoResult></OJPTripInfoDelivery></ServiceDelivery></OJPResponse></OJP>`;
const update = (minutes = 0): TransitRealtime => ({ checkedAt: stamp, estimatedDeparture: time(10 + minutes).toISOString(), estimatedArrival: time(30 + minutes).toISOString(), departurePlatform: null, arrivalPlatform: null, cancelled: false, departureCancelled: false, arrivalCancelled: false, undefinedDelay: false });
function fixture() {
  const network = emptyNetwork();
  ["A", "B", "C"].forEach((id, i) => network.stops.set(id, { id, name: id, lat: 47, lon: 8 + i * .1 }));
  const ride = (id: string, from: string, to: string, departure: number, arrival: number): TransitLeg => ({ mode: "transit", from, to, fromId: from, toId: to, departure: time(departure), arrival: time(arrival), departurePlatform: "1", arrivalPlatform: "2", service: id, serviceName: null, category: "IR", operator: "SBB", direction: null,
    ojp: { ...ref, journeyRef: id, fromRef: from, toRef: to, departure: time(departure).toISOString(), arrival: time(arrival).toISOString() } });
  for (const leg of [ride("first", "A", "B", 10, 30), ride("second", "B", "C", 34, 50)]) network.edges.set(leg.service, { id: leg.service, from: leg.fromId!, to: leg.toId!, leg });
  const origin = { label: "A", lat: 47, lon: 8, stopId: "A" }, destination = { label: "C", lat: 47, lon: 8.2, stopId: "C" };
  const options = { ...DEFAULT_OPTIONS, maxBikeMinutes: 0, maxAccessMinutes: 0, maxEgressMinutes: 0, boardingMinutes: 3 };
  return { network, origin, destination, options };
}
it("requests explanatory realtime and retains scheduled exact-segment identity", () => {
  const d = parseOjpDetails(xml(), ref); assert.equal(d.realtime!.estimatedDeparture, time(15).toISOString()); assert.equal(d.realtime!.departurePlatform, "4");
  assert.equal(ref.departure, time(10).toISOString());
  assert.match(ojpTripInfoRequest(ref, stamp), /<UseRealtimeData>explanatory/);
  const p = { id: "A", name: "A", lat: 47, lon: 8 };
  assert.match(ojpTripRequest({ from: p, to: p, departure: stamp }, false, stamp), /<UseRealtimeData>explanatory/);
  assert.throws(() => parseOjpDetails(xml(), { ...ref, operatingDay: "2026-10-10" }), /mismatch/);
  assert.throws(() => parseOjpDetails(xml(), { ...ref, departure: time(11).toISOString() }), /segment/);
});
it("parses the retained real explanatory OJP response at its recorded check time",()=>{
 const raw=readFileSync(new URL("./fixtures/ojp-live-2026-10-11/trip.xml",import.meta.url),"utf8");
 assert.equal(createHash("sha256").update(raw).digest("hex"),"380fc6480b9321402f11513155dc5c0a249222b2341b002fa7c9190f4c1971a7");
 assert.equal((raw.match(/<(?:[\w-]+:)?EstimatedTime>/g)??[]).length,34);
 const legs=parseOjpConnections(raw,false).filter(l=>l.mode==="transit");
 assert.equal(legs.filter(l=>!l.intermediateExit&&(l.realtime?.estimatedDeparture||l.realtime?.estimatedArrival)).length,7);
 assert.equal(legs.filter(l=>l.intermediateExit&&(l.realtime?.estimatedDeparture||l.realtime?.estimatedArrival)).length,10);
 assert.ok(legs.every(l=>l.realtime&&!realtimeStale(l.realtime,Date.parse("2026-10-11T19:28:17Z"))));
 assert.ok(legs.some(l=>l.realtime?.estimatedDeparture!==l.departure||l.realtime?.estimatedArrival!==l.arrival));
});
it("replays the real IC8 TripInfo response through selected-journey refresh without changing scheduled identity",()=>{
 const record=JSON.parse(readFileSync(new URL("./fixtures/ojp-live-2026-10-13/tripinfo.json",import.meta.url),"utf8"));
 const network=emptyNetwork();addOjpConnections(network,{legs:[record.leg],checked:record.checked,warnings:record.warnings});
 const before=[...network.edges.values()][0].leg,ref=before.ojp;
 const after=applyRealtimeService(before,record.tripInfo);
 assert.equal(after.ojp,ref);assert.equal(after.departure,before.departure);assert.equal(after.arrival,before.arrival);
 assert.equal(after.realtime!.estimatedDeparture,"2026-10-13T21:01:36.000Z");
 assert.equal(after.realtime!.estimatedArrival,"2026-10-13T22:02:30.000Z");
 assert.equal(departureTiming(after,Date.parse(record.tripInfo.checked)).freshness,"fresh");
 assert.equal(arrivalTiming(after,Date.parse(record.tripInfo.checked)).basis,"estimated");
});
it("distinguishes cancellation, skipped boarding, unknown delay and absent estimates from on-time", () => {
  assert.equal(parseOjpDetails(xml("<Cancelled>true</Cancelled><UndefinedDelay>true</UndefinedDelay>"), ref).realtime!.cancelled, true);
  const skipped = parseOjpDetails(xml("", "", "", "<NotServicedStop>true</NotServicedStop>"), ref).realtime!;
  assert.equal(skipped.departureCancelled, true); assert.equal(skipped.estimatedDeparture, null); assert.equal(skipped.estimatedArrival, null);
  assert.equal(parseOjpDetails(xml("", "malformed", time(9).toISOString()), ref).realtime!.estimatedArrival, null);
  assert.equal(realtimeStale(update(), +time(3)), true); assert.equal(realtimeStale(update(), +time(1)), false);
});
it("never calls estimates fresh when the provider omitted its response timestamp",()=>{
 const details=parseOjpDetails(xml().replace(`<ResponseTimestamp>${stamp}</ResponseTimestamp>`,""),ref);
 assert.equal(details.realtime!.providerTimestampVerified,false);
 assert.equal(realtimeStale(details.realtime!,Date.parse(details.realtime!.checkedAt)),true);
});
it("retains the last provider time after a failed refresh while immediately withdrawing freshness",()=>{
 const original=update(5),failed=failedRealtimeRefresh(original,time(1).toISOString());
 assert.equal(failed.checkedAt,stamp);assert.equal(failed.estimatedArrival,original.estimatedArrival);
 assert.equal(realtimeStale(failed,+time(1)),true);assert.equal(realtimeStale(original,+time(1)),false);
 const leg=fixture().network.edges.get("first")!.leg;leg.realtime=failed;
 assert.equal(departureTiming(leg,+time(1)).refreshFailed,true);
 assert.equal(departureTiming(leg,+time(1)).freshness,"stale");
 assert.equal(failedRealtimeRefresh(undefined).estimatedArrival,null);
});
it("shows scheduled context rather than a usable prediction for cancelled or indefinite-delay services",()=>{
 const leg=fixture().network.edges.get("first")!.leg;
 for(const override of [{cancelled:true},{undefinedDelay:true}]){
  leg.realtime={...update(5),...override};
  assert.equal(+departureTiming(leg,+time(1)).at!,+leg.departure!);
  assert.equal(+arrivalTiming(leg,+time(1)).at!,+leg.arrival!);
  assert.equal(departureTiming(leg,+time(1)).basis,"scheduled");
  assert.equal(departureTiming(leg,+time(1)).delayMinutes,undefined);
 }
});
it("refreshes bicycle restrictions and reservation requirements on the selected dated service",()=>{
 const f=fixture(),raw=solve(f.network,f.origin,f.destination,time(0),f.options,"baseline").journeys[0];
 const leg=raw.transitLegs[0],originalEvidence=leg.bicycleEvidence;
 const details=parseOjpDetails(xml(),ref);
 const changed=applyRealtimeService(leg,{...details,rule:{...details.rule,permission:"prohibited",bikeReservation:"required",notes:["Bicycle carriage suspended"]}});
 assert.equal(carriageForLeg(changed).permission,"prohibited");assert.equal(carriageForLeg(changed).bikeReservation,"required");
 const updates=new Map([[realtimeKey(leg),{bicycleEvidence:changed.bicycleEvidence,bicycleAttributes:changed.bicycleAttributes}]]);
 const checked=realtimeJourney(raw,new Map(),3,undefined,updates,+time(0));
 assert.equal(checked.feasibility,"broken");assert.match(checked.issues.join(" "),/bicycle carriage is prohibited/);
 assert.equal(realtimeJourney(raw,new Map(),3,undefined,updates,+time(0),undefined,false).feasibility,"broken",
  "Recorded bicycle carriage remains authoritative if the global preference changes");
 const legacy={...raw,transitLegs:raw.transitLegs.map(l=>({...l,bicycleOnBoard:undefined}))};
 assert.notEqual(realtimeJourney(legacy,new Map(),3,undefined,updates,+time(0),undefined,false).feasibility,"broken");
 assert.equal(leg.bicycleEvidence,originalEvidence);assert.equal(changed.departure,leg.departure);assert.equal(changed.ojp,leg.ojp);
});
it("keeps a passenger-only prefix feasible and excludes its bicycle ban from reservation reporting", () => {
  const f = fixture(), raw = solve(f.network, f.origin, f.destination, time(0), f.options, "baseline").journeys[0];
  const leg = raw.transitLegs[0];
  const details = parseOjpDetails(xml("", ref.departure, ref.arrival), ref);
  const banned = applyRealtimeService(leg, { ...details, rule: { ...details.rule, permission: "prohibited",
    bikeReservation: "required", notes: ["Bicycles prohibited"] } });
  const passenger = { ...raw, transitLegs: [{ ...banned, bicycleOnBoard: false }, ...raw.transitLegs.slice(1)] };
  const checked = realtimeJourney(passenger, new Map(), 3, undefined, undefined, +time(0));
  assert.notEqual(checked.feasibility, "broken");
  const report = journeyDataReport(passenger, DEFAULT_FARE_PROFILE);
  assert.equal(report.services[0].permission, "bicycle-off-transit");
  assert.equal(report.services[0].reservation, "not-applicable");
  assert.equal(report.services[0].bicycleOnBoard, false);
  assert.equal(report.services[1].bicycleOnBoard, true);
  const carrying = { ...passenger, transitLegs: [{ ...banned, bicycleOnBoard: true }, ...raw.transitLegs.slice(1)] };
  assert.equal(realtimeJourney(carrying, new Map(), 3, undefined, undefined, +time(0)).feasibility, "broken");
});
it("uses late and early estimates in both solvers and excludes cancelled services in every scope", () => {
  const f = fixture(), first = f.network.edges.get("first")!.leg;
  assert.ok(solve(f.network, f.origin, f.destination, time(0), f.options, "baseline").journeys.length);
  first.realtime = update(5);
  for (const bicycleScope of ["confirmed", "allow-uncertain", "all-transit"] as const) {
    const options = { ...f.options, bicycleScope };
    assert.equal(solve(f.network, f.origin, f.destination, time(0), options, "baseline").journeys.length, 0);
    assert.equal(solveWaypoints(f.network, [f.origin, f.destination], time(0), options, "baseline").journeys.length, 0);
  }
  first.realtime = { ...update(), cancelled: true };
  assert.equal(solve(f.network, f.origin, f.destination, time(0), { ...f.options, bicycleScope: "all-transit" }, "baseline").journeys.length, 0);
  first.realtime = update(-5);
  assert.equal(+departureTime(first)!, +time(5)); assert.equal(+arrivalTime(first)!, +time(25));
});
it("keeps a disrupted selected journey and fare identities visible with a missed-connection warning", () => {
  const f = fixture(), raw = solve(f.network, f.origin, f.destination, time(0), f.options, "baseline").journeys[0];
  const original = raw.transitLegs[0]; original.fareSources = [];
  const result = realtimeJourney(raw, new Map([[realtimeKey(original), update(5)]]));
  assert.equal(result.journey.id, raw.id); assert.equal(result.journey.transitLegs[0].departure, original.departure);
  assert.equal(result.journey.transitLegs[0].fareSources, original.fareSources); assert.equal(original.realtime, undefined);
  assert.ok(result.issues.some(s => /connection.*no longer feasible/.test(s)));
});
it("uses current platform evidence and never reuses an exact planned-platform allowance after a change", () => {
  const f = fixture(), a = f.network.edges.get("first")!.leg, b = f.network.edges.get("second")!.leg;
  b.transferRules = [{ incomingJourneyRef: a.ojp!.journeyRef, incomingOperatingDay: ref.operatingDay, operatingDay: ref.operatingDay, fromRef: "B", toRef: "B", arrival: a.ojp!.arrival, departure: b.ojp!.departure, seconds: 600, kind: "walk" }];
  assert.equal(boardingCheck([a], b, +time(30), 3).source, "ojp");
  b.realtime = { ...update(), estimatedDeparture: null, estimatedArrival: null, departurePlatform: "8" };
  assert.equal(effectivePlatform(b, "departure"), "8"); assert.notEqual(boardingCheck([a], b, +time(30), 3).source, "ojp");
});
it("coalesces concurrent realtime checks and refreshes after the short cache lifetime", async t => {
  let calls = 0; t.mock.timers.enable({ apis: ["Date"], now: +time(0) });
  const handle = createOjpHandler(async () => { calls++; return new Response(xml()); }, 0);
  const request = () => new Request("https://app.example/api/ojp/tripinfo", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(ref) });
  const results = await Promise.all([handle(request(), { OJP_API_KEY: "test" }), handle(request(), { OJP_API_KEY: "test" })]);
  assert.equal(calls, 1); assert.equal((await results[0].json() as { realtime: TransitRealtime }).realtime.departurePlatform, "4");
  t.mock.timers.tick(16_000); await handle(request(), { OJP_API_KEY: "test" }); assert.equal(calls, 2);
});
