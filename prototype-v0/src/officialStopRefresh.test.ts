import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { createOfficialStopLoader, STOP_COUNT_URL, STOP_EXPORT_URL, STOP_METADATA_URL, type StopDigestStream } from "../server/officialStopRefresh.ts";
import { handleStopIndex } from "../server/stopIndexHandler.ts";
import { OfficialStopIndex } from "./stopIndex.ts";

const START = Date.parse("2026-11-30T06:00:00Z"), PROCESSED = "2026-11-30T05:05:00Z";
const request = new Request("https://app.test/api/stops/v1?lat=47.378&lon=8.54&minutes=20&from=2026-11-30");
const baseline = { source: { url: "https://data.sbb.ch/", retrievedAt: "2026-11-29T06:00:00Z", dataProcessedAt: "2026-11-29T05:05:00Z",
  sha256: "1".repeat(64), metadataSha256: "2".repeat(64), rawRows: 2, records: 2, excluded: {} }, reviewedThrough: "2026-12-29" };
const row = (number: number, name: string, lat: number, lon: number) => ({ number, designationofficial: name, geopos: { lat, lon },
  sloid: `ch:1:sloid:${number}`, validfrom: "2026-01-01", validto: "9999-12-31", stoppoint: "true", operatingpointwithtimetable: "true",
  meansoftransport: "BUS", isocountrycode: "CH", editiondate: "2026-11-30T05:00:00Z" });
const rows = [row(8503000, "Zürich HB", 47.378, 8.54), row(8509786, "Laax GR, posta", 46.8065, 9.2581),
  { ...row(8500000, "No coordinate", 0, 0), geopos: null }];
const metadata = () => ({ dataset_id: "dienststellen-gemass-opentransportdataswiss", metas: { default: {
  data_processed: PROCESSED, update_frequency: "DAILY", records_count: rows.length, license: "https://data.sbb.ch/page/licence",
} } });
const jsonl = (data: unknown[] = rows) => data.map(value => JSON.stringify(value)).join("\n") + "\n";
function streamResponse(text: string, chunkSize = 7) {
  const bytes = new TextEncoder().encode(text); let at = 0;
  return new Response(new ReadableStream<Uint8Array>({ pull(controller) {
    if (at >= bytes.length) { controller.close(); return; }
    controller.enqueue(bytes.subarray(at, at + chunkSize)); at += chunkSize;
  } }), { headers: { "Content-Type": "application/json" } });
}
function digestFactory(): StopDigestStream {
  const hash = createHash("sha256");
  let resolve!: (value: ArrayBuffer) => void, reject!: (error?: unknown) => void;
  const digest = new Promise<ArrayBuffer>((yes, no) => { resolve = yes; reject = no; });
  const stream = new WritableStream<Uint8Array>({ write(value) { hash.update(value); }, close() {
    const value = hash.digest(); resolve(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));
  }, abort(error) { reject(error); } });
  return Object.assign(stream, { digest });
}
class MemoryCache {
  data = new Map<string, { bytes: ArrayBuffer; headers: Headers; expires: number }>();
  readonly now: () => number;
  constructor(now: () => number) { this.now = now; }
  async match(key: Request) {
    const value = this.data.get(key.url);
    if (!value || value.expires <= this.now()) { this.data.delete(key.url); return undefined; }
    return new Response(value.bytes.slice(0), { headers: value.headers });
  }
  async put(key: Request, response: Response) {
    const ttl = Number(response.headers.get("Cache-Control")?.match(/max-age=(\d+)/)?.[1] ?? 0);
    this.data.set(key.url, { bytes: await response.arrayBuffer(), headers: new Headers(response.headers), expires: this.now() + ttl * 1000 });
  }
}
const asCache = (cache: MemoryCache) => cache as unknown as Cache;
const tasks = () => {
  const work: Promise<unknown>[] = [];
  return { work, background: (value: Promise<unknown>) => { work.push(value); }, async finish() {
    for (let i = 0; i < work.length; i++) await work[i];
  } };
};
function provider(options: { metadata?: (call: number) => unknown; body?: string; count?: number } = {}) {
  const urls: string[] = []; let metadataCalls = 0;
  const fetcher: typeof fetch = async input => {
    const url = String(input); urls.push(url);
    if (url === STOP_METADATA_URL) return Response.json(options.metadata?.(++metadataCalls) ?? metadata());
    if (url === STOP_COUNT_URL) return Response.json({ total_count: options.count ?? rows.length, results: [] });
    if (url === STOP_EXPORT_URL) return streamResponse(options.body ?? jsonl());
    throw new Error("Unexpected provider request");
  };
  return { fetcher, urls };
}

it("warms one streamed official edition without blocking stale lookups or parsing the stale bundle", async () => {
  const clock = () => START, cache = new MemoryCache(clock), observed = provider(), pending = tasks();
  let release!: (response: Response) => void, first = true, bundledLoads = 0;
  const gate = new Promise<Response>(resolve => { release = resolve; });
  const loader = createOfficialStopLoader({ now: clock, cache: asCache(cache), digestFactory, bundledMetadata: baseline as any,
    loadBundled: async () => { bundledLoads++; throw new Error("Stale bundle must not be parsed"); }, discardBundled: () => {},
    fetcher: async (url, init) => { if (first) { first = false; return gate; } return observed.fetcher(url, init); } });
  assert.equal(await loader.load(request, pending.background), undefined);
  assert.equal(await loader.load(request, pending.background), undefined);
  assert.equal(new Set(pending.work).size, 1, "Concurrent callers share one refresh");
  const fallback = await handleStopIndex(request, () => loader.load(request, pending.background), new Date(START));
  assert.equal((await fallback.json()).coverage, false);
  release(Response.json(metadata())); await pending.finish();
  const index = await loader.load(request);
  assert.ok(index); assert.equal(bundledLoads, 0);
  assert.equal(index.data.source.rawRows, 3); assert.equal(index.data.records.length, 2);
  assert.deepEqual(index.data.source.excluded, { invalid_coordinate: 1 });
  assert.equal(index.data.source.sha256, createHash("sha256").update(jsonl()).digest("hex"));
  assert.equal(index.data.source.url, STOP_EXPORT_URL); assert.equal(index.data.reviewedThrough, "2026-12-30");
  assert.equal(index.resolve("8503000")![2], "Zürich HB", "Split UTF-8 characters are reconstructed");
  assert.equal(loader.status().capable, true); assert.equal(loader.status().snapshotOrigin, "runtime");
  assert.deepEqual(observed.urls, [STOP_COUNT_URL, STOP_EXPORT_URL, STOP_METADATA_URL]);
  assert.equal(cache.data.size, 1);
  const response = await handleStopIndex(request, () => loader.load(request), new Date(START));
  assert.equal((await response.json()).coverage, true);
});

it("restores a checksum-verified current edition across isolates without another bulk download", async () => {
  const cache = new MemoryCache(() => START), observed = provider(), pending = tasks();
  const options = { now: () => START, cache: asCache(cache), digestFactory, bundledMetadata: baseline as any,
    loadBundled: async () => { throw new Error("No stale parse"); }, discardBundled: () => {}, fetcher: observed.fetcher };
  const first = createOfficialStopLoader(options); first.warm(request, pending.background); await pending.finish();
  const before = observed.urls.length, second = createOfficialStopLoader(options);
  assert.ok(await second.load(request));
  assert.equal(observed.urls.length, before); assert.equal(second.status().snapshotOrigin, "edge-cache");
  const check = tasks(); await second.load(request, check.background); await check.finish();
  assert.deepEqual(observed.urls.slice(before), [STOP_METADATA_URL], "An unchanged publisher edition only needs its small metadata");
});

it("selects the newer fresh edition across the bundled and edge-cached sources", async () => {
  const cache = new MemoryCache(() => START), observed = provider(), pending = tasks();
  const common = { now: () => START, cache: asCache(cache), digestFactory, discardBundled: () => {}, fetcher: observed.fetcher };
  const first = createOfficialStopLoader({ ...common, bundledMetadata: baseline as any });
  await first.load(request, pending.background); await pending.finish();
  const recorded = (await first.load(request))!;
  for (const [processed, origin] of [["2026-11-30T05:06:00Z", "bundled"], ["2026-11-30T05:04:00Z", "edge-cache"]] as const) {
    const source = { ...recorded.data.source, dataProcessedAt: processed }, metadata = { source, reviewedThrough: recorded.data.reviewedThrough };
    const bundled = new OfficialStopIndex({ ...recorded.data, source }); let loads = 0;
    const loader = createOfficialStopLoader({ ...common, bundledMetadata: metadata as any, loadBundled: async () => { loads++; return bundled; } });
    const index = await loader.load(request);
    assert.ok(index); assert.equal(loader.status().snapshotOrigin, origin);
    assert.equal(index.data.source.dataProcessedAt, origin === "bundled" ? processed : PROCESSED);
    assert.equal(loads, origin === "bundled" ? 1 : 0, "The older bundle is not parsed beside a newer cached edition");
  }
});

it("expires the active edition at its publisher boundary and shares bounded failure cooldown across isolates", async () => {
  let clock = START; const cache = new MemoryCache(() => clock), observed = provider(), pending = tasks();
  const options = { now: () => clock, cache: asCache(cache), digestFactory, bundledMetadata: baseline as any,
    loadBundled: async () => { throw new Error("No stale parse"); }, discardBundled: () => {}, fetcher: observed.fetcher };
  const loader = createOfficialStopLoader(options); await loader.load(request, pending.background); await pending.finish();
  clock = Date.parse(PROCESSED) + 86400_000;
  const expired = tasks(); assert.equal(await loader.load(request, expired.background), undefined); await expired.finish();
  const before = observed.urls.length, other = createOfficialStopLoader(options), retry = tasks();
  assert.equal(await other.load(request, retry.background), undefined); await retry.finish();
  assert.equal(observed.urls.length, before, "A cached failure suppresses cross-isolate retries");
  assert.equal(other.status().state, "cooldown"); assert.ok(cache.data.size <= 2);
  assert.equal(observed.urls.filter(url => url === STOP_EXPORT_URL).length, 1);
});

for (const rollover of ["before lookup", "during metadata"] as const)
it(`observes newer metadata while fresh and drops the old index when it expires ${rollover}`, async () => {
  let clock = START, discarded = 0, expireDuringMetadata = false;
  const source = { ...baseline.source, retrievedAt: "2026-11-30T05:10:00Z", dataProcessedAt: "2026-11-30T05:00:00Z" };
  const boundary = Date.parse(source.dataProcessedAt) + 86400_000;
  let bundled: OfficialStopIndex | undefined = new OfficialStopIndex({ schema: "reroute-official-stop-index-v1", source,
    reviewedThrough: "2026-12-30", records: [["8503000", "", "Zürich HB", 47.378, 8.54, ["TRAIN"], "2026-01-01", "9999-12-31", "CH"],
      ["8509786", "", "Laax GR, posta", 46.8065, 9.2581, ["BUS"], "2026-01-01", "9999-12-31", "CH"]] });
  const observed = provider({ metadata: () => { const value = metadata();
    value.metas.default.data_processed = new Date(clock - 60_000).toISOString(); return value; } });
  const cache = new MemoryCache(() => clock), pending = tasks();
  const loader = createOfficialStopLoader({ now: () => clock, cache: asCache(cache), digestFactory,
    bundledMetadata: { source, reviewedThrough: "2026-12-30" } as any, loadBundled: async () => bundled!,
    discardBundled: () => { discarded++; bundled = undefined; }, fetcher: (url, init) => {
      if (String(url) === STOP_METADATA_URL && expireDuringMetadata) clock = boundary;
      if (String(url) === STOP_EXPORT_URL) assert.equal(bundled, undefined, "Release the old bundled index before streaming its successor");
      return observed.fetcher(url, init);
    } });
  assert.equal(await loader.load(request, pending.background), bundled); await pending.finish();
  assert.deepEqual(observed.urls, [STOP_METADATA_URL], "A newer edition does not create a second parsed index while the active one is still fresh");
  assert.equal(discarded, 0); assert.equal(loader.status().snapshotOrigin, "bundled");
  clock = boundary - (rollover === "during metadata" ? 1 : 0); expireDuringMetadata = rollover === "during metadata";
  const renewal = tasks(); assert.equal(await loader.load(request, renewal.background), undefined); await renewal.finish();
  assert.ok(discarded > 0); assert.equal(loader.status().snapshotOrigin, "runtime");
  assert.equal(observed.urls.filter(url => url === STOP_EXPORT_URL).length, 1);
  assert.equal((await loader.load(request))?.data.source.dataProcessedAt, new Date(clock - 60_000).toISOString());
});

for (const [name, change] of [
  ["dataset", (value: any) => { value.dataset_id = "another-dataset"; }],
  ["frequency", (value: any) => { value.metas.default.update_frequency = "WEEKLY"; }],
  ["future edition", (value: any) => { value.metas.default.data_processed = "2026-12-01T05:05:00Z"; }],
  ["stale edition", (value: any) => { value.metas.default.data_processed = "2026-11-29T05:05:00Z"; }],
  ["licence", (value: any) => { value.metas.default.license = "https://example.test/other-terms"; }],
  ["oversized directory", (value: any) => { value.metas.default.records_count = 75_001; }],
] as const) it(`rejects an unreviewed ${name} before requesting a bulk stop export`, async () => {
  const value = metadata(); change(value);
  const observed = provider({ metadata: () => value }), pending = tasks(), cache = new MemoryCache(() => START);
  const loader = createOfficialStopLoader({ now: () => START, cache: asCache(cache), digestFactory, bundledMetadata: baseline as any,
    discardBundled: () => {}, fetcher: observed.fetcher });
  await loader.load(request, pending.background); await pending.finish();
  assert.equal(await loader.load(request), undefined); assert.deepEqual(observed.urls, [STOP_METADATA_URL]);
  assert.ok(![...cache.data.keys()].some(key => key.endsWith("/didok")));
});

for (const [name, body] of [
  ["truncated export", jsonl(rows.slice(0, 2))],
  ["duplicate identity", jsonl([rows[0], rows[0], rows[2]])],
  ["invalid date", jsonl([{ ...rows[0], validto: "2026-02-30" }, rows[1], rows[2]])],
  ["oversized line", jsonl([{ ...rows[0], designationofficial: "x".repeat(33_000) }, rows[1], rows[2]])],
  ["oversized mode field", jsonl([{ ...rows[0], meansoftransport: "|".repeat(30_000) }, rows[1], rows[2]])],
  ["too many modes", jsonl([{ ...rows[0], meansoftransport: Array(17).fill("BUS").join("|") }, rows[1], rows[2]])],
  ["changed filter", jsonl([{ ...rows[0], stoppoint: "false" }, rows[1], rows[2]])],
] as const) it(`does not publish a ${name}`, async () => {
  const observed = provider({ body }), pending = tasks(), cache = new MemoryCache(() => START);
  const loader = createOfficialStopLoader({ now: () => START, cache: asCache(cache), digestFactory, bundledMetadata: baseline as any,
    discardBundled: () => {}, fetcher: observed.fetcher });
  await loader.load(request, pending.background); await pending.finish();
  assert.equal(await loader.load(request), undefined);
  assert.ok(![...cache.data.keys()].some(key => key.endsWith("/didok")));
});

it("rejects an edition change between metadata observations without updating the review window", async () => {
  const observed = provider({ metadata: call => { const value = metadata();
    if (call === 2) value.metas.default.data_processed = "2026-11-30T05:06:00Z"; return value; } });
  const pending = tasks(), cache = new MemoryCache(() => START);
  const loader = createOfficialStopLoader({ now: () => START, cache: asCache(cache), digestFactory, bundledMetadata: baseline as any,
    discardBundled: () => {}, fetcher: observed.fetcher });
  await loader.load(request, pending.background); await pending.finish();
  assert.equal(await loader.load(request), undefined); assert.equal(loader.status().snapshotOrigin, "none");
});

it("does not fetch the bulk directory without edge caching or streaming hashing", async () => {
  for (const withCache of [false, true]) {
    const observed = provider(), pending = tasks(), cache = new MemoryCache(() => START);
    const loader = createOfficialStopLoader({ now: () => START, ...(withCache ? { cache: asCache(cache) } : { digestFactory }),
      bundledMetadata: baseline as any, discardBundled: () => {}, fetcher: observed.fetcher });
    assert.equal(await loader.load(request, pending.background), undefined); await pending.finish();
    assert.equal(observed.urls.length, 0); assert.equal(loader.status().capable, false);
  }
});

it("keeps a fresh bundle usable when no background refresh capability is present", async () => {
  const source = { ...baseline.source, retrievedAt: new Date(START).toISOString(), dataProcessedAt: PROCESSED };
  const index = new OfficialStopIndex({ schema: "reroute-official-stop-index-v1", source,
    reviewedThrough: "2026-12-30", records: [["8503000", "", "Zürich HB", 47.378, 8.54, ["TRAIN"], "2026-01-01", "9999-12-31", "CH"],
      ["8509786", "", "Laax GR, posta", 46.8065, 9.2581, ["BUS"], "2026-01-01", "9999-12-31", "CH"]] });
  const observed = provider(), loader = createOfficialStopLoader({ now: () => START, bundledMetadata: { source, reviewedThrough: "2026-12-30" } as any,
    loadBundled: async () => index, fetcher: observed.fetcher });
  assert.equal(await loader.load(request), index); assert.equal(observed.urls.length, 0);
});

it("bounds the entire refresh when a provider request does not finish", async () => {
  const pending = tasks(), cache = new MemoryCache(() => START); let aborted = false;
  const loader = createOfficialStopLoader({ now: () => START, cache: asCache(cache), digestFactory, bundledMetadata: baseline as any,
    discardBundled: () => {}, deadlineMs: 25, fetcher: (_url, init) => new Promise((_resolve, reject) => {
      init!.signal!.addEventListener("abort", () => { aborted = true; reject(init!.signal!.reason); }, { once: true });
    }) });
  await loader.load(request, pending.background);
  // Keep the test event loop alive; AbortSignal.timeout itself is unref'ed.
  await Promise.race([pending.finish(), new Promise((_, reject) => setTimeout(() => reject(new Error("Refresh did not finish")), 250))]);
  assert.equal(aborted, true); assert.equal(await loader.load(request), undefined);
  assert.equal(loader.status().state, "cooldown");
});
