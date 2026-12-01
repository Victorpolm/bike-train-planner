import assert from "node:assert/strict";
import { it } from "node:test";
import { readFileSync } from "node:fs";
import { refreshPublishedRoutingEvidence } from "./routingEvidenceSnapshot.ts";
import { DEFAULT_OPTIONS, emptyNetwork, type Solution } from "./model.ts";
import { bicyclePermission, type BicycleEvidence } from "./bicyclePermission.ts";
import { interpretBicycleAttributes } from "./bicycleCarriage.ts";
import { plan, updateBicycleEvidence, type SearchSession } from "./api.ts";
import { OjpClient } from "./ojpClient.ts";
import { parseOjpConnections } from "./ojp.ts";
import { solveRoutingRequest, type RoutingRequest } from "./routingRequest.ts";
import type { SolverWorkerPort } from "./routingExecutor.ts";
import type { Journey, TransitLeg } from "./routing.ts";

function fixture(withBicycle = true) {
  const start = new Date("2026-11-28T10:00:00Z"), departure = new Date(+start + 5 * 60_000);
  const evidence: BicycleEvidence = { permission: "allowed", fromId: "a", toId: "b", departure: departure.toISOString(),
    service: "Fixture ferry", operator: "unreviewed-test-operator", conditions: [],
    source: { title: "test", url: "https://example.invalid", checked: start.toISOString() } };
  const leg: TransitLeg = { mode: "transit", from: "A", to: "B", fromId: "a", toId: "b", departure,
    arrival: new Date(+start + 15 * 60_000), service: evidence.service, serviceName: null, operator: evidence.operator,
    direction: null, departurePlatform: null, arrivalPlatform: null, bicycleEvidence: evidence,
    bicycleWithTraveller: withBicycle, bicycleOnBoard: withBicycle };
  const station = (id: string) => ({ id, name: id, lat: 47, lon: 8, distanceKm: 0, bikeMinutes: 0 });
  const journey: Journey = { id: "fixture", startTime: start, originStation: station("a"), destinationStation: station("b"),
    departure, arrival: leg.arrival!, trainMinutes: 10, waitMinutes: 5, totalMinutes: 15, changes: 0,
    services: [leg.service], transitLegs: [structuredClone(leg)] };
  const solution: Solution = { journeys: [journey], reachable: [], explored: 1, retained: 1, limited: false };
  const scope = { baseline: solution, extended: solution }, network = emptyNetwork();
  network.edges.set("ferry", { id: "ferry", from: "a", to: "b", leg });
  return { network, options: { ...DEFAULT_OPTIONS }, baseline: solution, extended: solution,
    possible: scope, confirmed: scope, allTransit: scope, routingEvidencePending: false };
}

it("invalidates a late ban independently without mutating aliased cached scopes", () => {
  const session = fixture(), original = session.baseline, leg = session.network.edges.get("ferry")!.leg;
  assert.equal(bicyclePermission(leg), "confirmed");
  leg.bicycleEvidence = { ...leg.bicycleEvidence!, permission: "prohibited" };
  assert.equal(refreshPublishedRoutingEvidence(session), true);
  assert.equal(session.baseline.journeys.length, 0); assert.equal(session.confirmed.baseline.journeys.length, 0);
  assert.equal(session.allTransit.baseline.journeys.length, 1);
  assert.equal(bicyclePermission(session.allTransit.baseline.journeys[0].transitLegs[0]), "prohibited");
  assert.equal(session.routingEvidencePending, true); assert.equal(session.baseline.limited, false); assert.equal(original.journeys.length, 1);
  assert.equal(bicyclePermission(original.journeys[0].transitLegs[0]), "confirmed");
  assert.equal(refreshPublishedRoutingEvidence(session), false);
});

it("preserves passenger-only custody and refreshes reservation evidence before reranking", () => {
  const session = fixture(false), leg = session.network.edges.get("ferry")!.leg;
  leg.bicycleEvidence = { ...leg.bicycleEvidence!, permission: "prohibited",
    prerequisites: { bikeTicket: "required", bikeReservation: "required" } };
  assert.equal(refreshPublishedRoutingEvidence(session), true);
  for (const scope of [session.possible, session.confirmed, session.allTransit]) {
    assert.equal(scope.baseline.journeys.length, 1);
    const published = scope.baseline.journeys[0].transitLegs[0];
    assert.equal(published.bicycleOnBoard, false); assert.equal(published.bicycleWithTraveller, false);
    assert.equal(published.bicycleEvidence?.prerequisites?.bikeReservation, "required");
  }
});

it("does not copy evidence from a different dated service section", () => {
  const session = fixture(), leg = session.network.edges.get("ferry")!.leg;
  leg.bicycleEvidence = { ...leg.bicycleEvidence!, permission: "prohibited" };
  leg.arrival = new Date(+leg.arrival! + 60_000);
  assert.equal(refreshPublishedRoutingEvidence(session), false);
  assert.equal(bicyclePermission(session.baseline.journeys[0].transitLegs[0]), "confirmed");
});

it("drops an old timed journey when its OJP section reference was demonstrably superseded", () => {
  const session = fixture(), leg = session.network.edges.get("ferry")!.leg;
  leg.ojp = { journeyRef: "fixture", operatingDay: "2026-11-28", fromRef: "a", toRef: "b", fromOrder: 1, toOrder: 2,
    departure: leg.departure!.toISOString(), arrival: leg.arrival!.toISOString(), bikeFiltered: true, attributes: [] };
  session.baseline.journeys[0].transitLegs[0] = structuredClone(leg);
  leg.arrival = new Date(+leg.arrival! + 60_000);
  assert.equal(refreshPublishedRoutingEvidence(session), true);
  for (const scope of [session.possible, session.confirmed, session.allTransit]) assert.equal(scope.baseline.journeys.length, 0);
});

it("drops expired formation-only confirmation even without any evidence write", () => {
  const session = fixture(), leg = session.network.edges.get("ferry")!.leg, realNow = Date.now;
  const now = +leg.departure!;
  leg.bicycleEvidence = { ...leg.bicycleEvidence!, permission: "unknown", formation: { status: "matched",
    checked: new Date(now).toISOString(), source: "https://example.invalid", message: "test",
    rule: interpretBicycleAttributes([{ code: "A__VH", text: "", scope: "service" }]) } };
  session.baseline.journeys[0].transitLegs[0] = structuredClone(leg);
  try {
    Date.now = () => now; assert.equal(bicyclePermission(leg), "confirmed");
    assert.equal(refreshPublishedRoutingEvidence(session), false);
    Date.now = () => now + 120_001;
    assert.equal(refreshPublishedRoutingEvidence(session), true);
    assert.equal(session.confirmed.baseline.journeys.length, 0);
    assert.equal(session.possible.baseline.journeys.length, 1);
  } finally { Date.now = realNow; }
});

it("applies manual conservative invalidation even when the request was already aborted", async () => {
  const input = fixture(), controller = new AbortController(); controller.abort();
  const session = { ...input, client: { signal: controller.signal }, requestSignal: controller.signal } as SearchSession;
  const leg = session.network.edges.get("ferry")!.leg; let published = 0;
  await updateBicycleEvidence(session, leg, { ...leg.bicycleEvidence!, permission: "prohibited" }, () => { published++; });
  assert.equal(published, 1); assert.equal(session.baseline.journeys.length, 0);
  assert.equal(session.allTransit!.baseline.journeys.length, 1);
});

it("a delayed Worker followed by the search deadline cannot restore a late bicycle ban", async () => {
  const xml = readFileSync(new URL("./fixtures/ojp-2026-09-24/water-on.xml", import.meta.url), "utf8");
  const input = parseOjpConnections(xml, true).find(leg => leg.mode === "transit")!;
  const gate = () => { let release!: () => void; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; };
  const checked = "2026-09-24T17:32:00Z", details = gate(), began = gate(), held = gate();
  let blocked: HeldWorker | undefined, lateReply: (() => void) | undefined;
  class HeldWorker implements SolverWorkerPort {
    onmessage: SolverWorkerPort["onmessage"] = null;
    onerror: SolverWorkerPort["onerror"] = null;
    onmessageerror: SolverWorkerPort["onmessageerror"] = null;
    terminated = false;
    postMessage(message: { id: number; request: RoutingRequest }) {
      const clone = structuredClone(message), handler = this.onmessage;
      const reply = () => handler?.({ data: { id: clone.id, calculation: solveRoutingRequest(clone.request) } } as MessageEvent);
      if ([...clone.request.network.edges.values()].some(edge => bicyclePermission(edge.leg) === "prohibited")) {
        blocked = this; lateReply = reply; held.release();
      } else queueMicrotask(reply);
    }
    terminate() { this.terminated = true; }
  }
  const oldWorker = Object.getOwnPropertyDescriptor(globalThis, "Worker"), controller = new AbortController();
  const history: { chosen: number; confirmed: number; bannedComparison: boolean }[] = [];
  const fetcher: typeof fetch = async url => {
    if (String(url).endsWith("tripinfo")) { began.release(); await details.promise;
      return Response.json({ checked, rule: interpretBicycleAttributes([{ code: "A__VN", text: "", scope: "service" }]) }); }
    return Response.json({ legs: [input], checked, warnings: [] });
  };
  try {
    Object.defineProperty(globalThis, "Worker", { configurable: true, value: HeldWorker });
    const pending = plan({ ...input.from, label: input.from.name, stopId: input.from.id }, { ...input.to, label: input.to.name, stopId: input.to.id }, "baseline",
      { ...DEFAULT_OPTIONS, maxBikeMinutes: 0, maxAccessMinutes: 0, maxEgressMinutes: 0 }, controller.signal, () => {}, session => {
        history.push({ chosen: session.baseline.journeys.length, confirmed: session.confirmed?.baseline.journeys.length ?? 0,
          bannedComparison: !!session.allTransit?.baseline.journeys.some(journey => journey.transitLegs.some(leg => bicyclePermission(leg) === "prohibited")) });
      }, { start: new Date(Date.parse(input.departure) - 600_000), deadlineMs: 300, gapMs: 0, cyclingClient: null,
        ojpClient: new OjpClient(controller.signal, fetcher), fetcher: async () => { throw new Error("Unexpected fallback"); } });
    await began.promise; assert.ok(history.some(snapshot => snapshot.chosen > 0));
    details.release(); await held.promise;
    assert.deepEqual(history.at(-1), { chosen: 0, confirmed: 0, bannedComparison: true });
    const result = await pending;
    assert.equal(result.searchIncomplete, true); assert.equal(result.baseline.journeys.length, 0);
    assert.equal(result.confirmed!.baseline.journeys.length, 0); assert.ok(result.allTransit!.baseline.journeys.length);
    assert.equal(blocked?.terminated, true);
    const count = history.length; lateReply?.(); await Promise.resolve();
    assert.equal(history.length, count); assert.equal(result.baseline.journeys.length, 0);
  } finally {
    controller.abort(); details.release();
    if (oldWorker) Object.defineProperty(globalThis, "Worker", oldWorker); else Reflect.deleteProperty(globalThis, "Worker");
  }
});
