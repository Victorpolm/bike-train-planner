import assert from "node:assert/strict";
import { it } from "node:test";
import fixture from "./fixtures/laax-bicycle-sections-2026-11-30.json" with { type: "json" };
import { emptyNetwork, type Network } from "./model.ts";
import { addOjpConnections, OjpClient } from "./ojpClient.ts";
import { bicyclePermission } from "./bicyclePermission.ts";
import { carriageForLeg } from "./bicycleCarriage.ts";
import { applyRealtimeService } from "./realtimeService.ts";
import type { OjpConnections, OjpDetails, OjpLeg } from "./ojp.ts";

function capturedNetwork() {
  const network = emptyNetwork();
  addOjpConnections(network, { legs: [fixture.full, fixture.prefix] as OjpLeg[], checked: fixture.checked, warnings: [] });
  return network;
}
const section = (network: Network) => [...network.edges.values()].find(edge => edge.leg.to === "Laax GR, Marcau")!.leg;
const full = (network: Network) => [...network.edges.values()].find(edge => edge.leg.to === "Laax GR, posta")!.leg;
const verification = () => structuredClone(fixture.verification) as OjpConnections;

it("reproduces the late Zürich–Laax evidence gap without erasing the confirmed full bus section", () => {
  const network = capturedNetwork(), prefix = section(network), whole = full(network);
  assert.equal(prefix.intermediateExit, true);
  assert.equal(bicyclePermission(prefix), "uncertain");
  assert.equal(bicyclePermission(whole), "confirmed");
  assert.equal(bicyclePermission(applyRealtimeService(prefix, fixture.prefixDetails as OjpDetails)), "uncertain");
  assert.equal(bicyclePermission(applyRealtimeService(whole, fixture.fullDetails as OjpDetails)), "confirmed");
  assert.equal(carriageForLeg(whole).bikeReservation, "not-required");
  assert.equal(carriageForLeg(whole).capacityAvailability, "unknown");
});

it("verifies the actual Marcau exit with its exact filtered service and spends only its two-call allowance", async () => {
  const network = capturedNetwork(), prefix = section(network), beforeFull = full(network);
  const edges = network.edges.size, stops = network.stops.size;
  let requests = 0, claims = 0;
  const client = new OjpClient(new AbortController().signal, async (url, init) => {
    requests++;
    assert.equal(url, "/api/ojp/connections");
    assert.deepEqual(JSON.parse(String(init?.body)), {
      from: fixture.prefix.from, to: fixture.prefix.to, departure: fixture.prefix.departure,
    });
    const data = verification();
    // An unrelated returned option must not expand the graph during evidence
    // checking or establish permission for the selected departure.
    data.legs.push({ ...structuredClone(fixture.full) as OjpLeg,
      to: { ...fixture.full.to, id: "unrelated-stop", name: "Unrelated stop" } });
    return Response.json(data);
  });
  const claim = (calls: number) => { claims += calls; return true; };
  assert.equal(client.bicycleInvestigationCost(prefix), 2);
  assert.equal(client.bicycleInvestigationCost(beforeFull), 1);
  assert.equal(client.pendingBicycleInvestigationCost(network, [prefix, prefix, beforeFull]), 3, "Exact repeated sections count once");
  await client.investigateBicycles(network, claim, [prefix]);
  await client.investigateBicycles(network, claim, [prefix]);
  assert.equal(requests, 1); assert.equal(claims, 2);
  assert.equal(client.remainingBicycleInvestigations, 0);
  assert.equal(client.pendingBicycleInvestigationCost(network, [prefix]), 0);
  const result = section(network);
  assert.equal(bicyclePermission(result), "confirmed");
  assert.equal(result.bicycleEvidence!.basis, "ojp-filter");
  assert.equal(result.bicycleEvidence!.source.title, "OJP bicycle-compatible section search");
  assert.equal(result.bicycleEvidence!.source.checked, fixture.verification.checked);
  assert.equal(result.bicycleEvidence!.prerequisites!.bikeReservation, "unknown", "The filter does not establish a booking exemption");
  assert.equal(carriageForLeg(result).bikeReservation, "not-required", "The separately attributed Swiss rule still applies");
  assert.equal(carriageForLeg(result).capacityAvailability, "unknown");
  assert.equal(network.edges.size, edges); assert.equal(network.stops.size, stops);
  assert.equal(full(network), beforeFull);
});

it("retains the exact positive proof and its timestamp across later unfiltered and empty-detail responses", async () => {
  const network = capturedNetwork();
  const client = new OjpClient(new AbortController().signal, async () => Response.json(verification()));
  await client.investigateBicycles(network, () => true, [section(network)]);
  const proof = structuredClone(section(network).bicycleEvidence!.source);
  const later = "2026-11-29T22:10:00.000Z";
  addOjpConnections(network, { legs: [fixture.prefix] as OjpLeg[], checked: later, warnings: [] });
  assert.equal(bicyclePermission(section(network)), "confirmed");
  assert.equal(section(network).bicycleEvidence!.basis, "ojp-filter");
  assert.deepEqual(section(network).bicycleEvidence!.source, proof);
  const refreshed = applyRealtimeService(section(network), { ...fixture.prefixDetails as OjpDetails, checked: later });
  assert.equal(bicyclePermission(refreshed), "confirmed");
  assert.deepEqual(refreshed.bicycleEvidence!.source, proof);
  assert.equal(refreshed.bicycleEvidence!.detailCheck!.checked, later, "A newer lookup is tracked without freshening older proof");
});

const mismatches: [string, (leg: OjpLeg) => void][] = [
  ["journey", leg => { leg.reference!.journeyRef += "-different"; }],
  ["operating day", leg => { leg.reference!.operatingDay = "2026-12-01"; }],
  ["boarding platform", leg => { leg.reference!.fromRef += "-different"; }],
  ["alighting platform", leg => { leg.reference!.toRef += "-different"; }],
  ["departure", leg => { leg.reference!.departure = "2026-11-30T06:58:00.000Z"; }],
  ["arrival", leg => { leg.reference!.arrival = "2026-11-30T07:44:00.000Z"; }],
  ["returned departure", leg => { leg.departure = "2026-11-30T06:58:00.000Z"; }],
  ["returned arrival", leg => { leg.arrival = "2026-11-30T07:44:00.000Z"; }],
  ["boarding order", leg => { leg.reference!.fromOrder += 1; }],
  ["alighting order", leg => { leg.reference!.toOrder += 1; }],
  ["operator", leg => { leg.operator = "different-operator"; }],
  ["category", leg => { leg.category = "IR"; }],
  ["service", leg => { leg.service = "B 82"; }],
];
for (const [name, change] of mismatches) it(`does not use another ${name} as proof of the selected bicycle section`, async () => {
  const network = capturedNetwork(), data = verification();
  change(data.legs[0]);
  const client = new OjpClient(new AbortController().signal, async () => Response.json(data));
  await client.investigateBicycles(network, () => true, [section(network)]);
  assert.equal(bicyclePermission(section(network)), "uncertain");
  assert.equal(section(network).bicycleEvidence!.detailCheck!.status, "no-match");
  assert.equal(bicyclePermission(full(network)), "confirmed");
  assert.equal(network.edges.size, 2);
});

it("does not use a full filtered leg or another unverified synthetic prefix as exact-section proof", async () => {
  const network = capturedNetwork();
  const client = new OjpClient(new AbortController().signal, async () => Response.json({
    legs: [fixture.full, fixture.prefix], checked: fixture.checked, warnings: [],
  }));
  await client.investigateBicycles(network, () => true, [section(network)]);
  assert.equal(bicyclePermission(section(network)), "uncertain");
  assert.equal(bicyclePermission(full(network)), "confirmed");
});

it("keeps bans added while an exact-section check is in flight stronger than the positive filter", async () => {
  const network = capturedNetwork(), prefix = section(network);
  const client = new OjpClient(new AbortController().signal, async () => {
    const edge = [...network.edges.values()].find(edge => edge.leg.to === prefix.to)!;
    edge.leg = { ...edge.leg, bicycleEvidence: { ...edge.leg.bicycleEvidence!, permission: "prohibited",
      source: { ...edge.leg.bicycleEvidence!.source, title: "Concurrent dated ban" },
      conditions: ["A concurrent dated response prohibits bicycle carriage."] } };
    return Response.json(verification());
  });
  await client.investigateBicycles(network, () => true, [prefix]);
  assert.equal(bicyclePermission(section(network)), "prohibited");
  assert.equal(section(network).bicycleEvidence!.source.title, "Concurrent dated ban");
  assert.ok(section(network).bicycleEvidence!.conditions.some(note => note.includes("prohibits")));
});

it("retains the provenance of an explicit ban when a later graph response allows the section", () => {
  const network = capturedNetwork(), prefix = section(network);
  prefix.bicycleEvidence!.permission = "prohibited";
  prefix.bicycleEvidence!.basis = "service-rule";
  const proof = structuredClone(prefix.bicycleEvidence!.source);
  addOjpConnections(network, verification());
  assert.equal(bicyclePermission(section(network)), "prohibited");
  assert.equal(section(network).bicycleEvidence!.basis, "service-rule");
  assert.deepEqual(section(network).bicycleEvidence!.source, proof);
});

it("merges exact-section requirements without losing booking conflicts, loading conditions or capacity qualifications", async () => {
  const network = capturedNetwork(), prefix = section(network), data = verification();
  prefix.bicycleEvidence!.capacity = { subjectToSpace: true, wheelchairPriority: true };
  prefix.bicycleEvidence!.handling = { bagRequired: true, instructions: ["Transport bag required."] };
  prefix.bicycleEvidence!.prerequisites = { bikeTicket: "required", bikeReservation: "required", reservationUnspecified: false };
  // Controlled conflicting new conditions exercise the field merge. The live
  // response above contains no reservation or capacity verdict.
  data.legs[0].rule!.bikeReservation = "not-required";
  data.legs[0].rule!.capacity = { subjectToSpace: true, pushchairPriority: true };
  data.legs[0].rule!.handling = { bagProhibited: true, instructions: ["Transport bags are prohibited."] };
  const client = new OjpClient(new AbortController().signal, async () => Response.json(data));
  await client.investigateBicycles(network, () => true, [prefix]);
  const evidence = section(network).bicycleEvidence!;
  assert.equal(evidence.prerequisites!.bikeReservation, "unknown");
  assert.equal(evidence.prerequisites!.reservationUnspecified, false);
  assert.equal(evidence.prerequisites!.bikeTicket, "required");
  assert.ok(evidence.conditions.some(note => /conflicting reservation/i.test(note)));
  assert.deepEqual(evidence.capacity, { subjectToSpace: true, wheelchairPriority: true, pushchairPriority: true });
  assert.equal(evidence.handling!.bagRequired, true); assert.equal(evidence.handling!.bagProhibited, true);
  assert.equal(evidence.handling!.unresolved, true);
  assert.equal(bicyclePermission(section(network)), "uncertain");
});

it("does not start a two-call section check with only one investigation call left", async () => {
  const network = capturedNetwork();
  const client = new OjpClient(new AbortController().signal, async () => { throw new Error("Must not fetch"); });
  client.setBicycleInvestigationLimit(1);
  assert.equal(client.hasBicycleInvestigations(network, [section(network)]), false);
  await client.investigateBicycles(network, () => { throw new Error("Must not claim"); }, [section(network)]);
  assert.equal(section(network).bicycleEvidence!.detailCheck!.status, "budget-exhausted");
  assert.equal(bicyclePermission(section(network)), "uncertain");
});

it("retains uncertainty and spends no further calls after a failed exact-section query", async () => {
  const network = capturedNetwork(); let requests = 0;
  const client = new OjpClient(new AbortController().signal, async () => { requests++; throw new Error("Offline"); });
  await client.investigateBicycles(network, () => true, [section(network)]);
  await client.investigateBicycles(network, () => true, [section(network)]);
  assert.equal(requests, 1);
  assert.equal(section(network).bicycleEvidence!.detailCheck!.status, "failed");
  assert.equal(bicyclePermission(section(network)), "uncertain");
  assert.equal(bicyclePermission(full(network)), "confirmed");
});
