import assert from "node:assert/strict";
import { it } from "node:test";
import fixture from "./fixtures/operator-schwyz-2026-11-10.json" with { type: "json" };
import { emptyNetwork } from "./model.ts";
import { addOjpConnections } from "./ojpClient.ts";
import { carriageForLeg, interpretBicycleAttributes, withTripInfoRule } from "./bicycleCarriage.ts";
import { bicycleStatus } from "./bicycleStatus.ts";
import { StationTransferClient } from "./stationTransferClient.ts";
import { handleStationTransfers } from "../server/stationTransferHandler.ts";
import { reservationCoverage } from "./reservationCoverage.ts";
import { operatorBicycleRule } from "./operatorBicycleRules.ts";
import type { OjpLeg } from "./ojp.ts";
import type { TransitLeg } from "./routing.ts";

const notice = fixture.legs.find(l => l.service === "B 507")!.reference!.attributes.find(a => a.code === "I_13Z")!;
const attr = (text: string, code = "I_note") => ({ code, text, scope: "service" as const });
async function captured() {
  const network = emptyNetwork();
  const legs = fixture.legs.map(input => ({ ...input, rule: input.reference
    ? { ...interpretBicycleAttributes(input.reference.attributes, input.reference.bikeFiltered), reservationTimetable: input.rule?.reservationTimetable }
    : input.rule })) as OjpLeg[];
  addOjpConnections(network, { legs, checked: fixture.checked, warnings: fixture.warnings });
  await new StationTransferClient((input, init) => handleStationTransfers(new Request(new URL(String(input), "https://app.test"), init)))
    .hydrate(network, new AbortController().signal);
  return [...network.edges.values()].map(e => e.leg).filter(l => l.mode === "transit");
}
function changeIdentity(leg: TransitLeg, patch: Partial<TransitLeg>) {
  Object.assign(leg, patch);
  if (leg.bicycleEvidence) Object.assign(leg.bicycleEvidence, { operator: leg.operator, service: leg.service,
    fromId: leg.fromId, toId: leg.toId, departure: leg.departure!.toISOString() });
  return leg;
}
it("replays the reported Schwyz–Rüti query: seven missing reservations resolve, and the EC requirement survives", async () => {
  const legs = await captured();
  assert.equal(fixture.before.filter(l => l.reservation === "unknown").length, 7);
  assert.deepEqual(reservationCoverage(legs), { total: 15, required: 1, notRequired: 14, notApplicable: 0, unresolved: 0, gaps: {} });
  for (const leg of legs.filter(l => /^(B\s*50[17]|S(?:31|40))$/.test(l.service))) {
    const result = carriageForLeg(leg);
    assert.equal(result.permission, "confirmed");
    assert.equal(result.bikeReservation, "not-required");
    assert.equal(result.capacityAvailability, "unknown");
    assert.match(bicycleStatus(leg).title, /No reservation required · Carriage subject to available space/);
    assert.ok(result.reservationSource?.url);
    if (leg.category === "B") {
      assert.equal(result.nationalRule, null);
      assert.equal(bicycleStatus(leg).reservationBasis?.label, "Published rule");
      assert.equal(result.capacity?.wheelchairPriority, true);
      assert.equal(result.capacity?.pushchairPriority, true);
      assert.match(result.guidance.join(" "), /wheelchairs and pushchairs/i);
    } else assert.equal(bicycleStatus(leg).reservationBasis?.label, "Published rule");
  }
});
it("recognizes the full observed capacity notice without interpreting it as a reservation exemption", () => {
  const rule = interpretBicycleAttributes([{ ...notice, scope: "service" }]);
  assert.equal(rule.permission, "allowed");
  assert.equal(rule.bikeReservation, "unknown");
  assert.equal(rule.reservationUnspecified, true);
  assert.deepEqual(rule.capacity, { subjectToSpace: true, wheelchairPriority: true, pushchairPriority: true });
  assert.equal(interpretBicycleAttributes([attr(notice.text + "; Anmeldung erforderlich")], true).reservationUnspecified, false);
  for(const attribute of [attr("Bicycles subject to special conditions", "I_13Z"), attr(notice.text, "A__VQ")])
    assert.equal(interpretBicycleAttributes([attribute], true).reservationUnspecified, true);
});
it("preserves capacity and priority across detail refresh and repeated service ingestion", async () => {
  const leg = (await captured()).find(l => l.service === "B 507")!;
  leg.bicycleEvidence = withTripInfoRule(leg.bicycleEvidence!, interpretBicycleAttributes([]), fixture.checked);
  assert.equal(carriageForLeg(leg).capacity?.pushchairPriority, true);
  assert.equal(carriageForLeg(leg).bikeReservation, "not-required");
  const network = emptyNetwork(), raw = fixture.legs.find(l => l.service === "B 507")! as OjpLeg;
  addOjpConnections(network, { legs: [{ ...raw, rule: interpretBicycleAttributes([attr(notice.text)], true) }], checked: fixture.checked, warnings: [] });
  addOjpConnections(network, { legs: [{ ...raw, rule: interpretBicycleAttributes([], true) }], checked: fixture.checked, warnings: [] });
  assert.equal([...network.edges.values()][0].leg.bicycleEvidence?.capacity?.wheelchairPriority, true);
});
it("applies reviewed provider policies independently of the timetable check", async () => {
  for (const operator of ["ojp:827", "ojp:839", "ojp:820"]) {
    const leg = changeIdentity((await captured()).find(l => l.service === "B 507")!, { operator, service: "B 1" });
    const result = carriageForLeg(leg);
    assert.equal(operatorBicycleRule(leg)?.reservationPolicy, "no-individual-requirement", operator);
    assert.equal(result.bikeReservation, "not-required", operator);
    assert.equal(result.capacityAvailability, "unknown");
    leg.bicycleEvidence!.prerequisites!.conditionsChecked = false;
    assert.equal(carriageForLeg(leg).bikeReservation, "not-required");
  }
});
it("uses the reviewed operator rules without timetable bicycle data at every tested departure time", async () => {
  const legs = await captured();
  for (const service of ["B 501", "B 507", "S31", "S40"]) {
    for (const hour of [5, 7, 12, 17, 22]) {
      const leg = structuredClone(legs.find(l => l.service === service)!);
      assert.ok(leg, service);
      const duration = +leg.arrival! - +leg.departure!;
      leg.departure = new Date(`2026-11-10T${String(hour).padStart(2, "0")}:00:00+01:00`);
      leg.arrival = new Date(+leg.departure + duration);
      leg.bicycleEvidence = undefined;
      const result = carriageForLeg(leg);
      assert.equal(result.permission, "confirmed", `${service} at ${hour}`);
      assert.equal(result.bikeReservation, "not-required", `${service} at ${hour}`);
      assert.equal(result.nationalRule, null);
      assert.equal(result.capacityAvailability, "unknown");
      assert.equal(bicycleStatus(leg).reservationBasis?.label, "Published rule");
      assert.match(bicycleStatus(leg).title, /No reservation required · Carriage subject to available space/);
    }
  }
});
it("keeps the AAGS policy when timetable checks are incomplete or fail and after an empty refresh", async () => {
  for (const service of ["B 501", "B 507"]) {
    for (const status of ["failed", "budget-exhausted"] as const) {
      const leg = structuredClone((await captured()).find(l => l.service === service)!);
      leg.bicycleEvidence!.prerequisites!.conditionsChecked = false;
      leg.bicycleEvidence!.detailCheck = { status };
      assert.equal(carriageForLeg(leg).bikeReservation, "not-required");
      leg.bicycleEvidence = withTripInfoRule(leg.bicycleEvidence!, interpretBicycleAttributes([]), fixture.checked);
      assert.equal(carriageForLeg(leg).bikeReservation, "not-required");
      assert.equal(carriageForLeg(leg).reservationSource?.url, "https://www.aags.ch/service/reise-informationszentrum/nuetzliche-reisetipps/");
      assert.equal(carriageForLeg(leg).capacity?.pushchairPriority, true);
    }
  }
});
it("uses the Swiss reservation default without extending the scoped AAGS reservation policy", async () => {
  for (const service of ["", "B", "Special bus"]) {
    const leg = changeIdentity((await captured()).find(l => l.service === "B 507")!, { service });
    leg.bicycleEvidence = undefined;
    assert.equal(carriageForLeg(leg).bikeReservation, "not-required");
    assert.equal(carriageForLeg(leg).generalReservationRule?.basis,"default");
  }
});
it("resolves unknown wording by policy while retaining dated conflicts, special conditions, bans and requirements", async () => {
  for (const name of ["B 507", "S40"]) {
    for (const [attributes, expected] of [
      [[attr("", "A__VR")], "required"],
      [[attr("", "A__VR"), attr("Bicycles: No reservation required")], "unknown"],
      [[attr("Bicycles subject to special conditions")], "not-required"],
      [[attr("Bicycles: reservation requirement unknown")], "not-required"],
    ] as const) {
      const leg = (await captured()).find(l => l.service === name)!;
      leg.bicycleEvidence = withTripInfoRule(leg.bicycleEvidence!, interpretBicycleAttributes([...attributes]), fixture.checked);
      assert.equal(carriageForLeg(leg).bikeReservation, expected, name);
    }
    const banned = (await captured()).find(l => l.service === name)!;
    banned.bicycleEvidence = withTripInfoRule(banned.bicycleEvidence!, interpretBicycleAttributes([attr("", "A__VN")]), fixture.checked);
    assert.equal(carriageForLeg(banned).permission, "prohibited");
    assert.equal(bicycleStatus(banned).capacity, null);
  }
});
it("keeps AAGS bans and loading conditions distinct from the reservation default", async () => {
  for (const line of ["504", "505", "506", "535", "541"]) {
    const leg = changeIdentity((await captured()).find(l => l.service === "B 507")!, { service: `B ${line}` });
    assert.equal(carriageForLeg(leg).bikeReservation, line === "504" ? "not-required" : "unknown", line);
    assert.equal(carriageForLeg(leg).nationalRule, null);
    if (line !== "504") assert.equal(carriageForLeg(leg).permission, "prohibited");
  }
});
it("limits the SOB S-Bahn extension to identified domestic services and the reviewed date interval", async () => {
  for (const patch of [{ category: "B" }, { operator: "Unknown" }, { service: "Special train" }, { toId: "8000001" },
    { serviceName: "Replacement bus" }, { departure: new Date("invalid") },
    { departure: new Date("2027-02-27T10:00:00Z"), arrival: new Date("2027-02-27T11:00:00Z") },
    { departure: new Date("2026-11-09T10:00:00Z"), arrival: new Date("2026-11-09T11:00:00Z") },
    { arrival: new Date("2026-11-10T10:00:00Z") }]) {
    const leg = Object.assign((await captured()).find(l => l.service === "S40")!, patch);
    leg.bicycleEvidence = undefined;
    const unresolved=patch.toId || patch.serviceName || patch.departure && !Number.isFinite(+patch.departure) || patch.arrival && +patch.arrival<=+leg.departure!;
    assert.equal(carriageForLeg(leg).bikeReservation, unresolved ? "unknown" : "not-required", JSON.stringify(patch));
    assert.equal(carriageForLeg(leg).permission, "uncertain", JSON.stringify(patch));
  }
});
it("retains unresolved service exceptions and incompatible modes while allowing the general default for unknown operators", async () => {
  for (const patch of [{ operator: "TRANSN", service: "B 590" },
    { operator: "ojp:999999" }, { category: "SEV" },
    { toId: "8000001" }, { departure: new Date("2027-02-27T10:00:00Z"), arrival: new Date("2027-02-27T11:00:00Z") }]) {
    const leg = changeIdentity((await captured()).find(l => l.service === "B 507")!, patch);
    assert.equal(carriageForLeg(leg).bikeReservation, patch.operator === "ojp:999999" || patch.departure ? "not-required" : "unknown", JSON.stringify(patch));
  }
});
