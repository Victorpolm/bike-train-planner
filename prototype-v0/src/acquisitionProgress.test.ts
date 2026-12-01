import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { plan, updateBicycleEvidence, type SearchSession } from "./api.ts";
import { categorize, DEFAULT_OPTIONS, emptyNetwork } from "./model.ts";
import { interpretBicycleAttributes, carriageForLeg, withTripInfoRule } from "./bicycleCarriage.ts";
import { OjpClient, addOjpConnections } from "./ojpClient.ts";
import { parseOjpConnections, type OjpLeg } from "./ojp.ts";
import { createOjpHandler } from "../server/ojpHandler.ts";
import { createFormationService } from "../server/formationService.ts";
import { swissDateTimeInput } from "./departure.ts";
import { publicCapabilities, injectCapabilities } from "../server/capabilities.ts";
import { runtimeCapabilities } from "./capabilities.ts";
import { NationalTimetableClient } from "./nationalTimetableClient.ts";
import { readServerTiming } from "./serverTimingMetrics.ts";
import { bindSearchTiming, SearchTiming } from "./searchTiming.ts";
import { fetchJson } from "./http.ts";
import { ServerTiming } from "../server/serverTiming.ts";
import { bicyclePermission } from "./bicyclePermission.ts";
import { DEFAULT_FARE_PROFILE, fareSummary } from "./fares.ts";

const checked = "2026-09-24T17:32:00Z";
const fixture = (name: string) => readFileSync(new URL(`./fixtures/ojp-2026-09-24/${name}.xml`, import.meta.url), "utf8");
function gate() { let release!: () => void; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
const attribute = (code: string) => ({ code, text: "", scope: "service" as const });

it("returns paired timetable evidence without calling or waiting for formation", async () => {
  const day = swissDateTimeInput(new Date()).slice(0, 10);
  const xml = fixture("rail-off").replaceAll("2026-09-25", day);
  const first = parseOjpConnections(xml, false)[0];
  let ojp = 0, formations = 0, metered = 0;
  const secret = "fixture-secret-never-published";
  const handler = createOjpHandler(async url => {
    if (String(url).includes("/formation/")) { formations++; throw new Error("An initial response must not request formation"); }
    ojp++; return new Response(xml);
  }, 0, undefined, async () => { metered++; });
  const request = new Request("https://app.test/api/ojp/connections", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ from: first.from, to: first.to, departure: first.departure }) });
  const response = await handler(request, { OJP_API_KEY: secret, API_FORMATION_KEY: "fixture-formation" });
  const data = await response.json();
  assert.equal(response.status, 200); assert.ok(data.legs.length); assert.equal(formations, 0); assert.equal(ojp, 2); assert.equal(metered, 2);
  const header = response.headers.get("Server-Timing")!;
  assert.equal(readServerTiming(header)?.counts.ojp_calls, 2);
  assert.ok(readServerTiming(header)?.durations.upstream! >= 0);
  assert.doesNotMatch(header + JSON.stringify(data), /fixture-secret-never-published|fixture-formation/);
});

it("coalesces formation requests while cancelling subscribers independently", async () => {
  const held = gate(), started = gate(), day = swissDateTimeInput(new Date()).slice(0, 10);
  const ref = { journeyRef: "fixture", operatingDay: day, trainNumber: "123", operator: "SBB", evu: "SBBP", from: "A", to: "B", departure: day + "T09:00:00Z", arrival: day + "T10:00:00Z" };
  let calls = 0, quotas = 0, providerAborted = false;
  const service = createFormationService(async (_url, init) => { calls++; started.release(); init?.signal?.addEventListener("abort", () => { providerAborted = true; }); await held.promise; return Response.json({}); }, async () => { quotas++; });
  const first = new AbortController(), second = new AbortController();
  const firstTiming = new ServerTiming(), secondTiming = new ServerTiming();
  const a = service(ref, { API_FORMATION_KEY: "fixture" }, first.signal, firstTiming);
  await started.promise;
  const b = service({ ...ref, to: "C" }, { API_FORMATION_KEY: "fixture" }, second.signal, secondTiming);
  first.abort(); assert.equal((await a).status, "unavailable"); assert.equal(providerAborted, false);
  held.release(); assert.equal((await b).status, "unmatched"); assert.equal(calls, 1); assert.equal(quotas, 1);
  const shared = readServerTiming(secondTiming.response(new Response()).headers.get("Server-Timing"))!;
  assert.equal(shared.counts.formation_calls, 1); assert.equal(shared.counts.coalesced, 1); assert.ok(shared.durations.quota! >= 0);
});

it("bootstraps only boolean capabilities and connects clients without status probes", async () => {
  const flags = publicCapabilities({ OJP_API_KEY: "secret", API_FORMATION_KEY: "other-secret", SWISS_TIMETABLE_URL: "https://secret-host.example" });
  assert.deepEqual(flags, { ojp: true, formation: true, nationalTimetable: true });
  const html = injectCapabilities("<html><head></head><body></body></html>", { OJP_API_KEY: "secret" });
  assert.doesNotMatch(html, /secret/); assert.equal((html.match(/id="reroute-capabilities"/g) ?? []).length, 1);
  const updated = injectCapabilities(html, {}); assert.equal((updated.match(/id="reroute-capabilities"/g) ?? []).length, 1);
  const oldDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  try {
    Object.defineProperty(globalThis, "document", { configurable: true, value: { getElementById: () => ({ textContent: JSON.stringify(flags) }) } });
    const fetcher: typeof fetch = async () => { throw new Error("Unexpected status HTTP request"); };
    assert.ok(await OjpClient.connect(new AbortController().signal, fetcher));
    assert.ok(await NationalTimetableClient.connect(new AbortController().signal, fetcher));
    assert.deepEqual(runtimeCapabilities(), flags);
  } finally { if (oldDocument) Object.defineProperty(globalThis, "document", oldDocument); else Reflect.deleteProperty(globalThis, "document"); }
  assert.equal(runtimeCapabilities({ getElementById: () => ({ textContent: '{"ojp":"secret"}' }) as HTMLElement }), undefined);
});

it("keeps only allowlisted numerical Worker timings and records error responses too", async () => {
  let now = 0; const timing = new SearchTiming(() => now), controller = new AbortController(); bindSearchTiming(controller.signal, timing);
  await assert.rejects(fetchJson("/api/ojp/connections", controller.signal, 1000, async () => {
    now = 10; return new Response("busy", { status: 429, headers: { "Server-Timing": 'rr_quota;dur=8.5, rr_ojp_calls;desc="2", secret;desc="private", rr_queue;dur=-5' } });
  }));
  const report = timing.report();
  assert.deepEqual(report.server, { responses: 1, durations: { quota: 8.5 }, counts: { ojp_calls: 2 } });
  assert.doesNotMatch(JSON.stringify(report), /private|secret|connections/);
  report.server!.durations.quota = 999; assert.equal(timing.report().server!.durations.quota, 8.5);
});

for (const change of ["ban", "confirmation", "reservation"] as const) it(`publishes before optional checks, then applies a late ${change} in every scope`, async () => {
  const input = structuredClone(parseOjpConnections(fixture("water-on"), true).find(leg => leg.mode === "transit")!);
  if (change === "confirmation") { input.rule = interpretBicycleAttributes([]); input.operator = "unreviewed-test-operator"; input.service = "Unreviewed ferry"; }
  const details = gate(), began = gate(), first = gate(), controller = new AbortController();
  const history: { chosen: number; confirmed: number; pending: boolean }[] = [];
  let checks = 0;
  const fetcher: typeof fetch = async url => {
    if (String(url).endsWith("tripinfo")) { checks++; began.release(); await details.promise; return Response.json({ checked,
      rule: interpretBicycleAttributes([attribute(change === "ban" ? "A__VN" : change === "confirmation" ? "A__VH" : "A__VR")]) }); }
    return Response.json({ legs: [input], checked, warnings: [] });
  };
  const pending = plan({ ...input.from, label: input.from.name, stopId: input.from.id }, { ...input.to, label: input.to.name, stopId: input.to.id }, "baseline",
    { ...DEFAULT_OPTIONS, bicycleScope: change === "confirmation" ? "confirmed" : "allow-uncertain", maxBikeMinutes: 0, maxAccessMinutes: 0, maxEgressMinutes: 0 },
    controller.signal, () => {}, session => {
      history.push({ chosen: session.baseline.journeys.length, confirmed: session.confirmed?.baseline.journeys.length ?? 0, pending: !!session.evidencePending });
      if (session.network.edges.size && (session.baseline.journeys.length || change === "confirmation")) first.release();
    }, { start: new Date(Date.parse(input.departure) - 600_000), gapMs: 0, cyclingClient: null, ojpClient: new OjpClient(controller.signal, fetcher),
      fetcher: async () => { throw new Error("Unexpected fallback"); } });
  await first.promise; await began.promise;
  assert.ok(history.length); if (change !== "confirmation") assert.ok(history.some(state => state.chosen > 0));
  else assert.ok(history.every(state => state.confirmed === 0));
  details.release(); const session = await pending;
  assert.equal(checks, 1); assert.equal(session.evidencePending, false);
  if (change === "ban") { assert.equal(session.baseline.journeys.length, 0); assert.equal(session.confirmed!.baseline.journeys.length, 0); assert.ok(session.allTransit!.baseline.journeys.length); }
  else if (change === "confirmation") assert.ok(session.confirmed!.baseline.journeys.length);
  else assert.equal(carriageForLeg([...session.network.edges.values()][0].leg).bikeReservation, "required");
});

it("cancels progressive checks without applying a late response or publishing afterwards", async () => {
  const input = parseOjpConnections(fixture("water-on"), true).find(leg => leg.mode === "transit")!;
  const details = gate(), began = gate(), controller = new AbortController(); let updates = 0, latest: SearchSession | undefined;
  const fetcher: typeof fetch = async url => {
    if (String(url).endsWith("tripinfo")) { began.release(); await details.promise; return Response.json({ checked, rule: interpretBicycleAttributes([attribute("A__VN")]) }); }
    return Response.json({ legs: [input], checked, warnings: [] });
  };
  const pending = plan({ ...input.from, label: input.from.name, stopId: input.from.id }, { ...input.to, label: input.to.name, stopId: input.to.id }, "baseline",
    { ...DEFAULT_OPTIONS, maxBikeMinutes: 0, maxAccessMinutes: 0, maxEgressMinutes: 0 }, controller.signal, () => {}, next => { updates++; latest = next; },
    { start: new Date(Date.parse(input.departure) - 600_000), gapMs: 0, cyclingClient: null, ojpClient: new OjpClient(controller.signal, fetcher), fetcher: async () => { throw new Error("Unexpected fallback"); } });
  await began.promise; controller.abort(); const count = updates; details.release(); await assert.rejects(pending, { name: "AbortError" });
  await latest?.evidenceTask;
  assert.equal(updates, count); assert.notEqual([...latest!.network.edges.values()][0].leg.bicycleEvidence?.permission, "prohibited");
});


it("completes one leading three-service journey before spending evidence checks on alternatives", async () => {
  const start = new Date("2026-11-28T07:00:00Z"), controller = new AbortController();
  const stops = ["A", "B", "C", "D"].map((id, index) => ({ id, name: id, lat: 47 + index * .02, lon: 8 }));
  const leg = (from: typeof stops[number], to: typeof stops[number], number: number): OjpLeg => {
    const departure = new Date(+start + (5 + number * 20) * 60_000).toISOString(), arrival = new Date(+start + (15 + number * 20) * 60_000).toISOString();
    return { mode: "transit", from, to, departure, arrival, service: `Unreviewed ${number}`, serviceName: null, category: "R", operator: "unreviewed-test-operator",
      direction: null, departurePlatform: null, arrivalPlatform: null, rule: interpretBicycleAttributes([]),
      reference: { journeyRef: `test:${number}`, operatingDay: "2026-11-28", fromRef: from.id, toRef: to.id, departure, arrival, fromOrder: 1, toOrder: 2, bikeFiltered: false, attributes: [] } };
  };
  const chain = stops.slice(1).map((to, index) => leg(stops[index], to, index));
  const unrelated = Array.from({ length: 20 }, (_, index) => leg({ id: `X${index}`, name: `X${index}`, lat: 46, lon: 7 }, { id: `Y${index}`, name: `Y${index}`, lat: 46.01, lon: 7 }, index + 3));
  const inspected: string[] = [], snapshots: number[] = []; let pairs = 0;
  const client = new OjpClient(controller.signal, async (url, init) => {
    if (String(url).endsWith("tripinfo")) { inspected.push(JSON.parse(String(init!.body)).journeyRef); return Response.json({ checked, rule: interpretBicycleAttributes([attribute("A__VH")]) }); }
    pairs++; return Response.json({ legs: [...chain, ...unrelated], checked, warnings: [] });
  });
  const result = await plan({ ...stops[0], label: "A", stopId: "A" }, { ...stops[3], label: "D", stopId: "D" }, "baseline",
    { ...DEFAULT_OPTIONS, bicycleScope: "confirmed", maxBoardings: 4, maxBikeMinutes: 0, maxAccessMinutes: 0, maxEgressMinutes: 0 }, controller.signal, () => {},
    session => { if (session.network.edges.size) snapshots.push(session.confirmed?.baseline.journeys.length ?? 0); },
    { start, gapMs: 0, cyclingClient: null, ojpClient: client, fetcher: async () => { throw new Error("Unexpected fallback"); } });
  assert.deepEqual(inspected, ["test:0", "test:1", "test:2"]);
  assert.ok(snapshots.some(count => count === 0)); assert.ok(result.confirmed!.baseline.journeys.length);
  assert.equal(result.confirmed!.baseline.journeys[0].transitLegs.filter(item => item.mode === "transit").length, 3);
  assert.equal(result.evidencePending, false); assert.equal(result.client.requests, 2 * pairs + inspected.length);
});


it("preserves newly acquired bans when an older optional check fails", async () => {
  const input = structuredClone(parseOjpConnections(fixture("water-on"), true).find(leg => leg.mode === "transit")!);
  const network = emptyNetwork(), details = gate(), began = gate(), controller = new AbortController();
  addOjpConnections(network, { legs: [input], checked, warnings: [] });
  const client = new OjpClient(controller.signal, async () => { began.release(); await details.promise; throw new Error("Fixture failure"); });
  const pending = client.investigateBicycles(network, () => true);
  await began.promise;
  addOjpConnections(network, { legs: [{ ...input, rule: interpretBicycleAttributes([attribute("A__VN")]) }], checked, warnings: [] });
  details.release(); await pending;
  assert.equal(bicyclePermission([...network.edges.values()][0].leg), "prohibited");
  assert.equal([...network.edges.values()][0].leg.bicycleEvidence!.detailCheck!.status, "failed");
});

it("reranks reservation and complete-price winners after later exact-service evidence", async () => {
  const start = new Date("2026-11-28T07:00:00Z"), controller = new AbortController();
  const from = { id: "8503000", name: "Zürich HB", lat: 47.378, lon: 8.54 }, to = { id: "8507000", name: "Bern", lat: 46.949, lon: 7.44 };
  const make = (number: number): OjpLeg => {
    const departure = new Date(+start + 5 * 60_000).toISOString(), arrival = new Date(+start + (40 + 4 * number) * 60_000).toISOString();
    return { mode: "transit", from, to, departure, arrival, service: `IR ${35 + number}`, serviceName: null, category: "IR", operator: "SBB",
      direction: null, departurePlatform: null, arrivalPlatform: null, rule: interpretBicycleAttributes([attribute("A__VH")]),
      reference: { journeyRef: `price:${number}`, operatingDay: "2026-11-28", fromRef: from.id, toRef: to.id, departure, arrival,
        fromOrder: 1, toOrder: 2, bikeFiltered: false, attributes: [] } };
  };
  const legs = [make(0), make(1)], profile = { ...DEFAULT_FARE_PROFILE, passenger: "ga" as const, annualBikePass: true };
  const options = { ...DEFAULT_OPTIONS, bicycleScope: "confirmed" as const, objectives: ["fastest", "fewer-reservations", "cheapest"] as const,
    fareProfile: profile, maxBikeMinutes: 0, maxAccessMinutes: 0, maxEgressMinutes: 0 };
  const winners: string[] = [];
  const client = new OjpClient(controller.signal, async url => {
    if (String(url).endsWith("tripinfo")) throw new Error("Already reviewed SBB rules need no automatic lookup");
    return Response.json({ legs, checked, warnings: [] });
  });
  const record = (session: SearchSession) => {
    const cheapest = categorize(session.baseline.journeys, options, { profile, quotes: new Map() }).find(proposal => proposal.categories.includes("Lowest checked flexible price"));
    if (cheapest) winners.push(cheapest.journey.services[0]);
  };
  const result = await plan({ ...from, label: from.name, stopId: from.id }, { ...to, label: to.name, stopId: to.id }, "baseline", options,
    controller.signal, () => {}, record, { start, gapMs: 0, cyclingClient: null, ojpClient: client,
      fetcher: async () => { throw new Error("Unexpected fallback"); } });
  assert.ok(winners.includes("IR 35"));
  const target = [...result.network.edges.values()].find(edge => edge.leg.service === "IR 35")!.leg;
  await updateBicycleEvidence(result, target, withTripInfoRule(target.bicycleEvidence!, interpretBicycleAttributes([attribute("A__VR")]), checked), record);
  const proposals = categorize(result.baseline.journeys, options, { profile, quotes: new Map() });
  for (const category of ["Lowest checked flexible price", "Fewer mandatory bicycle reservations"])
    assert.equal(proposals.find(proposal => proposal.categories.includes(category))!.journey.services[0], "IR 36");
  const first = result.baseline.journeys.find(journey => journey.services[0] === "IR 35")!;
  assert.equal(fareSummary(first.transitLegs, profile).reservationChf, 2);
  assert.equal(winners.at(-1), "IR 36");
});
