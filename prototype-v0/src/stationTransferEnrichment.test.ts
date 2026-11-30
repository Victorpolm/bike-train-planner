import assert from "node:assert/strict";
import { it } from "node:test";
import { readFileSync } from "node:fs";
import { enrichConnectionTransfers } from "../server/ojpTransfers.ts";
import { bundledTransferData, type TransferData } from "../server/transferFeeds.ts";
import { handleStationTransfers, resolveStationTransferBatch } from "../server/stationTransferHandler.ts";
import { createOjpHandler } from "../server/ojpHandler.ts";
import { StationTransferClient } from "./stationTransferClient.ts";
import { addOjpConnections, OjpClient } from "./ojpClient.ts";
import { parseOjpConnections, type OjpConnections, type OjpLeg } from "./ojp.ts";
import { transferEndpointKey, transferEndpointQuery, type StaticTransferEndpoint } from "./staticTransfers.ts";
import { DEFAULT_OPTIONS, emptyNetwork, solve } from "./model.ts";
import { solveWaypoints } from "./waypoints.ts";
import { plan } from "./api.ts";
import { readServerTiming } from "./serverTimingMetrics.ts";

const base = await bundledTransferData(), signal = new AbortController().signal;
const start = new Date("2026-10-06T06:00:00Z"), at = (min: number) => new Date(+start + min * 60_000).toISOString();
const a = { id: "A", name: "A", lat: 47.5, lon: 8.7 }, zurich = { id: "8503000", name: "Zürich HB", lat: 47.3782, lon: 8.5402 }, d = { id: "D", name: "D", lat: 47.6, lon: 8.8 };
const origin = { ...a, label: a.name, stopId: a.id }, destination = { ...d, label: d.name, stopId: d.id };
const options = { ...DEFAULT_OPTIONS, maxBikeMinutes: 0, maxAccessMinutes: 0, maxEgressMinutes: 0, maxIntermediateMinutes: 0, bicycleScope: "allow-uncertain" as const };
function connection(minutes = 6): OjpConnections {
  const common = { mode: "transit" as const, category: null, operator: null, serviceName: null, direction: null };
  return { checked: start.toISOString(), warnings: [], legs: [
    { ...common, from: a, to: zurich, service: "In", departure: at(5), arrival: at(10), departurePlatform: null, arrivalPlatform: "41/42" },
    { ...common, from: zurich, to: d, service: "Out", departure: at(10 + minutes), arrival: at(30), departurePlatform: "18", arrivalPlatform: null },
  ] };
}
const api: typeof fetch = (input, init) => handleStationTransfers(new Request(new URL(String(input), "https://app.test"), init));
const network = (data: OjpConnections) => { const n = emptyNetwork(); addOjpConnections(n, data); return n; };
function gate() { let release!: () => void; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }

it("inline transfer results equal the standalone dated resolver and preserve the seven-minute rule in both solvers", async () => {
  for (const minutes of [6, 7]) {
    const data = await enrichConnectionTransfers(connection(minutes), async () => base), n = network(data);
    const endpoints = [...new Map([...n.edges.values()].flatMap(({ leg }) => ["arrival", "departure"].map(end => {
      const query = transferEndpointQuery(leg, end as "arrival" | "departure"); return [transferEndpointKey(query), query] as const;
    }))).values()];
    const response = await handleStationTransfers(new Request("https://app.test/api/station-transfers/v1", {
      method: "POST", body: JSON.stringify({ endpoints }) }));
    assert.deepEqual(JSON.parse(JSON.stringify(data.stationTransfers)), (await response.json()).endpoints);
    let calls = 0; const client = new StationTransferClient(async () => { calls++; throw new Error("No lookup should be needed"); });
    assert.equal(client.seed(n, data.stationTransfers), 4); await client.hydrate(n, signal); assert.equal(calls, 0);
    for (const result of [solve(n, origin, destination, start, options, "baseline"), solveWaypoints(n, [origin, destination], start, options, "baseline")])
      assert.equal(result.journeys.length, minutes === 7 ? 1 : 0);
  }
});

it("the asynchronous planner hydrates seeded evidence before every first publication without another HTTP request", async () => {
  for (const minutes of [6, 7]) {
    const data = await enrichConnectionTransfers(connection(minutes), async () => base);
    const ojpClient = new OjpClient(signal, async () => Response.json(data));
    let lookups = 0, publications = 0;
    const result = await plan(origin, destination, "baseline", options, signal, () => {}, session => {
      if (!session.network.edges.size) return;
      publications++;
      assert.ok([...session.network.edges.values()].every(({ leg }) => leg.stationArrival && leg.stationDeparture));
      assert.equal(session.baseline.journeys.length, minutes === 7 ? 1 : 0);
    }, { start, cyclingClient: null, gapMs: 0, ojpClient,
      stationTransferFetcher: async (input, init) => { lookups++; return api(input, init); },
      fetcher: async () => Response.json({ stations: [], connections: [] }) });
    assert.ok(publications > 0); assert.equal(lookups, 0); assert.equal(result.baseline.journeys.length, minutes === 7 ? 1 : 0);
  }
});

it("malformed, expired or unavailable enrichment cannot suppress the normal lookup", async () => {
  const data = await enrichConnectionTransfers(connection(), async () => base);
  const malformed: ((endpoint: StaticTransferEndpoint) => unknown)[] = [
    e => ({ ...e, key: e.key.replace("2026-10-06", "2026-10-07") }),
    e => ({ ...e, status: "invented" }),
    e => ({ ...e, id: undefined }),
    e => ({ ...e, minimums: { target: -1 } }),
    e => ({ ...e, minimums: { target: Infinity } }),
    e => ({ ...e, minimums: [] }),
    e => ({ ...e, stationMaximumSeconds: 86401 }),
    e => ({ ...e, stationIdentityVerified: "yes" }),
    e => ({ ...e, feed: { ...e.feed!, zipSha256: "bad" } }),
    e => ({ ...e, feed: { ...e.feed!, zipSha256: [e.feed!.zipSha256] } }),
    e => ({ ...e, feed: { ...e.feed!, source: "https://unverified.example/" } }),
    e => ({ ...e, feed: { ...e.feed!, validThrough: "2026-10-05" } }),
    e => ({ ...e, feed: { ...e.feed!, validFrom: "2026-02-30" } }),
    e => ({ ...e, feed: { ...e.feed!, generalRules: -1 } }),
    e => ({ key: e.key, status: "unavailable", feed: e.feed, reason: "Retry a dated lookup" }),
  ];
  for (const corrupt of malformed) {
    const values = structuredClone(data.stationTransfers!); values[0] = corrupt(values[0]) as StaticTransferEndpoint;
    const n = network(data); let calls = 0;
    const client = new StationTransferClient(async (input, init) => { calls++; return api(input, init); });
    assert.equal(client.seed(n, values), 3); await client.hydrate(n, signal); assert.equal(calls, 1);
    const incoming = [...n.edges.values()].find(({ leg }) => leg.service === "In")!.leg;
    assert.equal(incoming.stationArrival?.minimums?.["ch:1:sloid:3000:10:18"], 420);
  }
  for (const values of [[data.stationTransfers![0], data.stationTransfers![0]], Array(25).fill(data.stationTransfers![0]), [null]]) {
    assert.equal(new StationTransferClient(api).seed(network(data), values), 0);
  }
});

it("rejects array-valued hashes on the JSON wire instead of suppressing hydration and weakening the seven-minute rule", async () => {
  const data = await enrichConnectionTransfers(connection(6), async () => base), n = network(data);
  const malformed = JSON.parse(JSON.stringify(data.stationTransfers!.map(endpoint => ({ ...endpoint,
    feed: { ...endpoint.feed, zipSha256: [endpoint.feed!.zipSha256] } }))));
  let lookups = 0;
  const client = new StationTransferClient(async (input, init) => { lookups++; return api(input, init); });
  assert.equal(client.seed(n, malformed), 0); await client.hydrate(n, signal); assert.equal(lookups, 1);
  const incoming = [...n.edges.values()].find(({ leg }) => leg.service === "In")!.leg;
  assert.equal(incoming.stationArrival!.minimums!["ch:1:sloid:3000:10:18"], 420);
  for (const result of [solve(n, origin, destination, start, options, "baseline"), solveWaypoints(n, [origin, destination], start, options, "baseline")])
    assert.equal(result.journeys.length, 0);
});

it("rechecks graph-node remapping and platform/date changes instead of accepting another endpoint's key", async () => {
  const data = await enrichConnectionTransfers(connection(), async () => base);
  for (const kind of ["graph", "platform", "date"] as const) {
    const n = emptyNetwork();
    if (kind === "graph") n.stops.set("canonical-zurich", { ...zurich, id: "canonical-zurich" });
    addOjpConnections(n, data); let calls = 0;
    const client = new StationTransferClient(async (input, init) => { calls++; return api(input, init); });
    client.seed(n, data.stationTransfers);
    const incoming = [...n.edges.values()].find(({ leg }) => leg.service === "In")!.leg;
    if (kind === "platform") incoming.arrivalPlatform = "7";
    if (kind === "date") incoming.arrival = new Date("2026-10-07T06:10:00Z");
    await client.hydrate(n, signal); assert.equal(calls, 1);
    assert.equal(incoming.stationArrival?.key, transferEndpointKey(transferEndpointQuery(incoming, "arrival")));
  }
});

it("does not replace already hydrated endpoints with a repeated older OJP payload", async () => {
  const data = await enrichConnectionTransfers(connection(), async () => base), n = network(data), client = new StationTransferClient(api);
  client.seed(n, data.stationTransfers); await client.hydrate(n, signal);
  const stale = structuredClone(data.stationTransfers!);
  stale[0].minimums!["ch:1:sloid:3000:10:18"] = 60;
  assert.equal(client.seed(n, stale), 0); await client.hydrate(n, signal);
  const incoming = [...n.edges.values()].find(({ leg }) => leg.service === "In")!.leg;
  assert.equal(incoming.stationArrival?.minimums?.["ch:1:sloid:3000:10:18"], 420);
});

it("caps inline work at 24 endpoints and leaves the remainder in bounded hydration batches", async () => {
  const original = connection().legs[0], legs = Array.from({ length: 60 }, (_, i) => ({ ...original, from: { ...a, id: `A${i}`, name: `A${i}` } }));
  const data = await enrichConnectionTransfers({ checked: start.toISOString(), warnings: [], legs }, async () => base);
  assert.equal(data.stationTransfers?.length, 24);
  const n = network(data), batches: number[] = [];
  const client = new StationTransferClient(async (input, init) => { batches.push(JSON.parse(String(init?.body)).endpoints.length); return api(input, init); });
  assert.equal(client.seed(n, data.stationTransfers), 24); await client.hydrate(n, signal);
  assert.deepEqual(batches, [24, 13]);
  assert.ok([...n.edges.values()].every(({ leg }) => leg.stationArrival && leg.stationDeparture));
  await assert.rejects(resolveStationTransferBatch(Array(25).fill({ ref: "8503000" }), async () => base));
});

it("uses the dated provider across the timetable boundary and limits enrichment to two operating dates", async () => {
  const days: string[] = [], original = connection().legs[0];
  const legs = ["2026-12-12", "2026-12-13", "2026-12-14"].map((day, i): OjpLeg => ({ ...original,
    from: { ...a, id: `A${i}`, name: `A${i}` }, departure: day + "T06:00:00Z", arrival: day + "T06:10:00Z" }));
  const successor: TransferData = { ...base, feed: { ...base.feed, version: "20261125", zipSha256: "a".repeat(64), validFrom: "2026-12-13", validThrough: "2027-12-11" } };
  const data = await enrichConnectionTransfers({ checked: start.toISOString(), warnings: [], legs }, async day => {
    days.push(day!); return day! < "2026-12-13" ? base : successor;
  });
  assert.deepEqual(days, ["2026-12-12", "2026-12-13"]);
  assert.equal(data.stationTransfers?.length, 4);
  assert.deepEqual(data.stationTransfers!.map(e => e.feed!.version), [base.feed.version, base.feed.version, successor.feed.version, successor.feed.version]);
  const uncovered = await enrichConnectionTransfers({ checked: start.toISOString(), warnings: [], legs: [legs[1]] }, async () => base);
  assert.ok(uncovered.stationTransfers!.every(e => e.status === "unavailable"));
  assert.equal(new StationTransferClient(api).seed(network(uncovered), uncovered.stationTransfers), 0);
});

const xml = readFileSync(new URL("./fixtures/ojp-2026-09-24/rail-off.xml", import.meta.url), "utf8");
const first = parseOjpConnections(xml, false).find(leg => leg.reference)!;
const request = (signal?: AbortSignal) => new Request("https://app.test/api/ojp/connections", { method: "POST", signal,
  headers: { "Content-Type": "application/json" }, body: JSON.stringify({ from: first.from, to: first.to, departure: first.departure }) });
const env = { OJP_API_KEY: "transfer-fixture-key" };

it("refreshes transfer editions on timetable cache hits without additional OJP calls and exposes numeric diagnostics", async () => {
  let upstream = 0, lookups = 0;
  const handler = createOjpHandler(async () => { upstream++; return new Response(xml); }, 0, undefined, async () => {});
  let edition = base;
  const provider = async () => { lookups++; return edition; };
  const initialResponse = await handler(request(), env, provider), initial = await initialResponse.json();
  assert.ok(initial.stationTransfers.length > 0); assert.equal(initial.stationTransfers[0].feed.version, base.feed.version);
  edition = { ...base, feed: { ...base.feed, version: "20261125", zipSha256: "b".repeat(64) } };
  const cachedResponse = await handler(request(), env, provider), cached = await cachedResponse.json();
  assert.equal(cached.stationTransfers[0].feed.version, "20261125"); assert.equal(upstream, 2); assert.equal(lookups, 2);
  const metrics = readServerTiming(cachedResponse.headers.get("Server-Timing"))!;
  assert.equal(metrics.counts.cache_hits, 1); assert.equal(metrics.counts.transfer_endpoints, cached.stationTransfers.length);
  assert.ok(metrics.durations.transfers! >= 0); assert.equal(metrics.counts.ojp_calls, undefined);
  assert.doesNotMatch(cachedResponse.headers.get("Server-Timing")!, /fixture-key|http|850/);
});

it("omits slow or failed optional enrichment without losing timetable results or poisoning the next cache hit", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const held = gate(), entered = gate(); let calls = 0;
  const handler = createOjpHandler(async () => { calls++; return new Response(xml); }, 0, undefined, async () => {});
  const pending = handler(request(), env, async () => { entered.release(); await held.promise; return base; });
  await entered.promise; t.mock.timers.tick(500);
  const response = await pending; assert.equal(response.status, 200);
  const data = await response.json(); assert.ok(data.legs.length); assert.equal(data.stationTransfers, undefined);
  held.release();
  const failed = await handler(request(), env, async () => { throw new Error("Transfer edition unavailable"); });
  assert.equal(failed.status, 200); assert.equal((await failed.json()).stationTransfers, undefined);
  const recovered = await (await handler(request(), env, async () => base)).json();
  assert.ok(recovered.stationTransfers.length); assert.equal(calls, 2);
});

it("cancels a response waiting for optional transfer data while retaining reusable timetable work", async () => {
  const held = gate(), entered = gate(), controller = new AbortController(); let calls = 0;
  const handler = createOjpHandler(async () => { calls++; return new Response(xml); }, 0, undefined, async () => {});
  const pending = handler(request(controller.signal), env, async () => { entered.release(); await held.promise; return base; });
  await entered.promise; controller.abort();
  assert.equal((await pending).status, 499); held.release();
  assert.equal((await handler(request(), env, async () => base)).status, 200); assert.equal(calls, 2);
});
