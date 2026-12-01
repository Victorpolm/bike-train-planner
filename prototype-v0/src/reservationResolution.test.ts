import assert from "node:assert/strict";
import { it } from "node:test";
import { emptyNetwork } from "./model.ts";
import { addOjpConnections, OjpClient } from "./ojpClient.ts";
import { carriageForLeg, interpretBicycleAttributes } from "./bicycleCarriage.ts";
import { reservationCoverage, reservationGap } from "./reservationCoverage.ts";
import type { OjpLeg } from "./ojp.ts";

function network(specialCondition = false) {
  const n = emptyNetwork();
  const from = { id: "8503000", name: "Zürich HB", lat: 47.378, lon: 8.54 };
  const to = { id: "8507000", name: "Bern", lat: 46.948, lon: 7.44 };
  const departure = "2026-11-03T08:00:00Z", arrival = "2026-11-03T09:00:00Z";
  const leg: OjpLeg = { mode: "transit", from, to, departure, arrival, operator: "Unreviewed", category: "R", service: "R test",
    serviceName: null, direction: null, departurePlatform: null, arrivalPlatform: null,
    reference: { journeyRef: "ch:1:sjyid:test", operatingDay: "2026-11-03", fromRef: from.id, toRef: to.id,
      fromOrder: 1, toOrder: 2, departure, arrival, bikeFiltered: true, attributes: [] },
    rule: interpretBicycleAttributes(specialCondition ? [{code:"I",text:"Bicycles: advance booking subject to special conditions",scope:"service"}] : [], true) };
  addOjpConnections(n, { legs: [leg], checked: "2026-11-02T12:00:00Z", warnings: [] });
  return n;
}
const first = (n: ReturnType<typeof network>) => [...n.edges.values()][0].leg;
it("explains unsuccessful timetable checks without treating a requirements-only index miss as an exemption",()=>{
  for(const [status,code] of [["out-of-period","timetable-expired"],["ambiguous","timetable-ambiguous"],
    ["unmatched-section","timetable-unmatched-section"],["unavailable","timetable-unavailable"],["no-match","timetable-no-match"]] as const){
    const n=network(true),leg=first(n);
    leg.bicycleEvidence!.detailCheck={status:"checked",checked:"2026-11-11"};
    leg.bicycleEvidence!.reservationTimetable={status,edition:"20261030",source:{title:"Official HRDF",url:"https://opentransportdata.swiss",checked:"2026-11-11"}};
    assert.equal(carriageForLeg(leg).bikeReservation,"unknown");assert.equal(reservationGap(leg)?.code,code);
    assert.equal(reservationCoverage([leg]).gaps[code],1);
    if(status==="no-match")assert.match(reservationGap(leg)!.message,/missing match does not establish an exemption/);
    leg.bicycleEvidence!.detailCheck.status="failed";assert.equal(reservationGap(leg)?.code,"lookup-failed");
  }
});
it("checks a general reservation default against exact details and deduplicates sections", async () => {
  const n = network(); let calls = 0;
  assert.equal(carriageForLeg(first(n)).permission, "confirmed");
  assert.equal(reservationGap(first(n)), null);
  assert.equal(carriageForLeg(first(n)).generalReservationRule?.basis,"default");
  const c = new OjpClient(new AbortController().signal, async () => {
    calls++; return Response.json({ checked: "2026-11-02T12:00:00Z", rule: interpretBicycleAttributes([{ code: "A__VR", text: "", scope: "service" }]) });
  });
  await c.investigateBicycles(n, () => true); await c.investigateBicycles(n, () => true);
  assert.equal(calls, 1); assert.equal(carriageForLeg(first(n)).bikeReservation, "required");
  assert.equal(reservationGap(first(n)), null);
  assert.deepEqual(reservationCoverage([first(n)]), { total: 1, required: 1, notRequired: 0, notApplicable: 0, unresolved: 0, gaps: {} });
});
it("distinguishes lookup failures while an explicit special condition prevents a general exemption", async () => {
  for (const state of ["budget", "failed", "checked"] as const) {
    const n = network(true);
    const c = new OjpClient(new AbortController().signal, async () => {
      if (state === "failed") throw new Error("offline");
      return Response.json({ checked: "2026-11-02T12:00:00Z", rule: interpretBicycleAttributes([]) });
    });
    await c.investigateBicycles(n, () => state !== "budget");
    assert.equal(carriageForLeg(first(n)).permission, "confirmed");
    assert.equal(carriageForLeg(first(n)).bikeReservation, "unknown");
    assert.equal(reservationGap(first(n))?.code, state === "budget" ? "lookup-budget" : state === "failed" ? "lookup-failed" : "policy-missing");
    assert.equal(reservationCoverage([first(n)]).unresolved, 1);
  }
});
it("skips prohibited services and already resolved operator policies", async () => {
  const n = network(); const leg = first(n);
  leg.operator = "BLS"; leg.bicycleEvidence!.operator = "BLS";
  const c = new OjpClient(new AbortController().signal, async () => { throw new Error("Should not fetch"); });
  let claims = 0; await c.investigateBicycles(n, () => { claims++; return true; });
  assert.equal(claims, 0);
  leg.bicycleEvidence!.permission = "prohibited";
  await c.investigateBicycles(n, () => { claims++; return true; });
  assert.equal(claims, 0); assert.equal(reservationCoverage([leg]).notApplicable, 1);
});
it("uses both legs of the first provider connection before a later competing departure", async () => {
  const n = network(), original = [...n.edges.values()][0]; n.edges.clear();
  for (const [index, time] of ["08:00", "09:00", "08:30"].entries()) {
    const leg = structuredClone(original.leg);
    leg.departure = new Date(`2026-11-03T${time}:00Z`); leg.arrival = new Date(+leg.departure + 20 * 60000);
    leg.ojp!.journeyRef += index; leg.ojp!.departure = leg.departure.toISOString(); leg.ojp!.arrival = leg.arrival.toISOString();
    leg.bicycleEvidence!.departure = leg.departure.toISOString();
    n.edges.set(String(index), { ...original, id: String(index), leg });
  }
  const inspected: string[] = [];
  const c = new OjpClient(new AbortController().signal, async (_url, init) => {
    inspected.push(JSON.parse(String(init!.body)).journeyRef);
    return Response.json({ checked: "2026-11-02T12:00:00Z", rule: interpretBicycleAttributes([]) });
  });
  await c.investigateBicycles(n, () => true);
  assert.deepEqual(inspected, ["ch:1:sjyid:test0", "ch:1:sjyid:test1"]);
  assert.equal(n.edges.get("2")!.leg.bicycleEvidence?.detailCheck?.status, "budget-exhausted");
});
