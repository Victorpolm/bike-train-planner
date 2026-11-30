import { OfficialStopIndex, stopSnapshotFresh, validStopDay, STOP_SNAPSHOT_MAX_AGE_MS,
  type OfficialStopRow, type StopIndexData } from "../src/stopIndex.ts";
import { bundledStopIndex, bundledStopMetadata, discardBundledStopIndex } from "./stopIndexHandler.ts";

const DATASET = "dienststellen-gemass-opentransportdataswiss";
export const STOP_METADATA_URL = `https://data.sbb.ch/api/explore/v2.1/catalog/datasets/${DATASET}`;
const WHERE = 'stoppoint="true" and operatingpointwithtimetable="true"';
const FIELDS = "geopos,number,sloid,designationofficial,validfrom,validto,operatingpointwithtimetable,stoppoint,isocountrycode,meansoftransport,editiondate";
export const STOP_EXPORT_URL = STOP_METADATA_URL + "/exports/jsonl?" + new URLSearchParams({
  select: FIELDS, where: WHERE, order_by: "number", lang: "en", timezone: "UTC",
});
export const STOP_COUNT_URL = STOP_METADATA_URL + "/records?" + new URLSearchParams({ where: WHERE, limit: "0" });
const CACHE_SCHEMA = "reroute-official-stop-cache-v1";
const MAX_ROWS = 75_000, MAX_EXPORT_BYTES = 24_000_000, MAX_CACHE_BYTES = 12_000_000, MAX_LINE = 32_768;
const DEADLINE_MS = 25_000, RETRY_MS = 5 * 60_000;
const encoder = new TextEncoder();
type Background = (work: Promise<unknown>) => void;
export type StopDigestStream = WritableStream<Uint8Array> & { digest: Promise<ArrayBuffer> };
type DigestFactory = () => StopDigestStream;
type Metadata = { processed: string; sha256: string; total: number };
const hex = (bytes: ArrayBuffer) => Array.from(new Uint8Array(bytes), value => value.toString(16).padStart(2, "0")).join("");
const hash = async (bytes: Uint8Array) => hex(await crypto.subtle.digest("SHA-256", bytes as BufferSource));
const expiry = (source: StopIndexData["source"]) => Math.min(Date.parse(source.retrievedAt), Date.parse(source.dataProcessedAt!)) + STOP_SNAPSHOT_MAX_AGE_MS;
const reviewBoundary = (retrievedAt: string) => new Date(Date.parse(retrievedAt.slice(0, 10)) + 30 * 86400_000).toISOString().slice(0, 10);

function nativeDigest(): DigestFactory | undefined {
  const Constructor = (crypto as Crypto & { DigestStream?: new (algorithm: string) => StopDigestStream }).DigestStream;
  return Constructor ? () => new Constructor("SHA-256") : undefined;
}
function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    void work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}
async function smallJson(response: Response, signal: AbortSignal, maximum = 512_000) {
  if (!response.ok || !response.body || Number(response.headers.get("Content-Length")) > maximum) throw new Error("Stop metadata unavailable");
  const reader = response.body.getReader(), decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0, text = "";
  try {
    for (;;) {
      const next = await abortable(reader.read(), signal); if (next.done) break;
      bytes += next.value.byteLength; if (bytes > maximum) throw new Error("Stop metadata too large");
      text += decoder.decode(next.value, { stream: true });
    }
    text += decoder.decode();
    return { value: JSON.parse(text), sha256: await hash(encoder.encode(text)) };
  } finally { await reader.cancel().catch(() => {}); }
}
async function metadata(fetcher: typeof fetch, signal: AbortSignal, now: number): Promise<Metadata> {
  const response = await fetcher(STOP_METADATA_URL, { redirect: "manual", signal, headers: { Accept: "application/json" } });
  const { value, sha256 } = await smallJson(response, signal), info = value?.metas?.default;
  const processed = info?.data_processed;
  if (value?.dataset_id !== DATASET || info?.update_frequency !== "DAILY"
    || !Number.isInteger(info?.records_count) || info.records_count < 1 || info.records_count > MAX_ROWS
    || typeof processed !== "string" || !Number.isFinite(Date.parse(processed)) || Date.parse(processed) > now
    || now - Date.parse(processed) >= STOP_SNAPSHOT_MAX_AGE_MS
    || !/^https:\/\/data\.sbb\.ch\/page\/licence\/?$/.test(info?.license ?? "")) throw new Error("Unreviewed stop metadata");
  return { processed, sha256, total: info.records_count };
}

/** JSONL is an official export format. Hash and parse the same bounded stream;
 * never retain the verbose full export, concatenate its bytes, or JSON.parse
 * a 55,000-object source array in the 128 MB Worker isolate. */
async function jsonLines(response: Response, maximum: number, consume: (value: unknown) => void,
  digest: DigestFactory, signal: AbortSignal): Promise<string> {
  if (!response.ok || !response.body || Number(response.headers.get("Content-Length")) > maximum) throw new Error("Stop export unavailable");
  const reader = response.body.getReader(), decoder = new TextDecoder("utf-8", { fatal: true });
  const stream = digest(), writer = stream.getWriter();
  void stream.digest.catch(() => {});
  let bytes = 0, tail = "", completed = false;
  const line = (text: string) => {
    if (text.length > MAX_LINE) throw new Error("Stop record too large");
    if (text.trim()) consume(JSON.parse(text));
  };
  try {
    for (;;) {
      const next = await abortable(reader.read(), signal); if (next.done) break;
      bytes += next.value.byteLength; if (bytes > maximum) throw new Error("Stop export too large");
      for (let offset = 0; offset < next.value.byteLength; offset += 16_384) {
        const part = next.value.subarray(offset, offset + 16_384);
        await abortable(writer.write(part), signal);
        tail += decoder.decode(part, { stream: true });
        let start = 0, end: number;
        while ((end = tail.indexOf("\n", start)) !== -1) { line(tail.slice(start, end)); start = end + 1; }
        tail = tail.slice(start); if (tail.length > MAX_LINE) throw new Error("Stop record too large");
      }
    }
    line(tail + decoder.decode());
    await abortable(writer.close(), signal); completed = true;
    return hex(await abortable(stream.digest, signal));
  } finally {
    await reader.cancel().catch(() => {});
    if (!completed) await writer.abort().catch(() => {});
  }
}
function sourceRow(value: unknown): OfficialStopRow | undefined {
  const row = value as Record<string, any>;
  if (!row || typeof row !== "object" || Array.isArray(row) || row.stoppoint !== "true" || row.operatingpointwithtimetable !== "true")
    throw new Error("Stop export filter mismatch");
  const point = row.geopos;
  if (!point || ![point.lat, point.lon].every(Number.isFinite) || Math.abs(point.lat) > 90 || Math.abs(point.lon) > 180
    || point.lat === 0 && point.lon === 0) return undefined;
  if (typeof row.number !== "string" && typeof row.number !== "number"
    || !/^\d{7}$/.test(String(row.number))
    || row.sloid != null && (typeof row.sloid !== "string" || row.sloid.length > 180)
    || typeof row.designationofficial !== "string" || !row.designationofficial || row.designationofficial.length > 250
    || !validStopDay(row.validfrom) || !validStopDay(row.validto) || row.validto < row.validfrom
    || !/^[A-Z]{2}$/.test(row.isocountrycode)
    || row.meansoftransport != null && (typeof row.meansoftransport !== "string" || row.meansoftransport.length > 512))
    throw new Error("Invalid stop fields");
  const modes = (row.meansoftransport || "UNKNOWN").split("|");
  if (modes.length > 16 || modes.some((mode: string) => !mode || mode.length > 32)) throw new Error("Invalid stop transport modes");
  return [String(row.number), row.sloid || "", row.designationofficial, point.lat, point.lon,
    modes, row.validfrom, row.validto, row.isocountrycode];
}
function cacheBlocks(data: StopIndexData): Iterable<Uint8Array> {
  return (function* () {
    yield encoder.encode(JSON.stringify({ schema: CACHE_SCHEMA, source: data.source, reviewedThrough: data.reviewedThrough }) + "\n");
    let block = "";
    for (const row of data.records) {
      block += JSON.stringify(row) + "\n";
      if (block.length >= 16_384) { yield encoder.encode(block); block = ""; }
    }
    if (block) yield encoder.encode(block);
  })();
}
async function cacheResponse(data: StopIndexData, digest: DigestFactory, signal: AbortSignal, now: number) {
  const stream = digest(), writer = stream.getWriter(); void stream.digest.catch(() => {});
  let bytes = 0;
  try {
    for (const block of cacheBlocks(data)) {
      bytes += block.byteLength; if (bytes > MAX_CACHE_BYTES) throw new Error("Compact stop cache too large");
      await abortable(writer.write(block), signal);
    }
    await abortable(writer.close(), signal);
  } catch (error) { await writer.abort().catch(() => {}); throw error; }
  const checksum = hex(await abortable(stream.digest, signal)), blocks = cacheBlocks(data)[Symbol.iterator]();
  if (!stopSnapshotFresh(data.source, now)) throw new Error("Stop snapshot expired during refresh");
  return new Response(new ReadableStream<Uint8Array>({ pull(controller) {
    const next = blocks.next(); if (next.done) controller.close(); else controller.enqueue(next.value);
  } }), { headers: { "Content-Type": "application/x-ndjson", "X-Stop-Cache-Sha256": checksum,
    "Content-Length": String(bytes), "Cache-Control": `public, max-age=${Math.max(1, Math.floor((expiry(data.source) - now) / 1000))}` } });
}

export function createOfficialStopLoader(options: { fetcher?: typeof fetch; now?: () => number; cache?: Cache;
  digestFactory?: DigestFactory; loadBundled?: typeof bundledStopIndex; bundledMetadata?: typeof bundledStopMetadata;
  discardBundled?: () => void; deadlineMs?: number } = {}) {
  const fetcher = options.fetcher ?? fetch, now = options.now ?? Date.now;
  const baseline = options.bundledMetadata ?? bundledStopMetadata, loadBundled = options.loadBundled ?? bundledStopIndex;
  const discard = options.discardBundled ?? discardBundledStopIndex;
  let active: OfficialStopIndex | undefined, initialized = false, initializing: Promise<void> | undefined;
  let pending: Promise<void> | undefined, retryAfter = 0, nextCheck = 0;
  let snapshotOrigin: "none" | "bundled" | "edge-cache" | "runtime" = "none", digestVerified = false, metadataCheckedAt: string | undefined;
  const edge = () => options.cache ?? (globalThis.caches as (CacheStorage & { default?: Cache }) | undefined)?.default;
  const digest = () => options.digestFactory ?? nativeDigest();
  const keys = (request: Request) => ({ positive: new Request(new URL("/api/stops-cache/v1/didok", request.url)),
    cooldown: new Request(new URL("/api/stops-cache/v1/cooldown", request.url)) });
  const install = (index: OfficialStopIndex, origin: typeof snapshotOrigin) => {
    active = index; snapshotOrigin = origin; nextCheck = expiry(index.data.source) - RETRY_MS;
  };
  async function restore(cache: Cache, key: Request, hashStream: DigestFactory, signal: AbortSignal) {
    const hit = await abortable(cache.match(key), signal); if (!hit) return;
    const expected = hit.headers.get("X-Stop-Cache-Sha256");
    if (!expected || !/^[a-f0-9]{64}$/.test(expected)) { await hit.body?.cancel(); return; }
    let header: { source: StopIndexData["source"]; reviewedThrough: string } | undefined;
    const records: OfficialStopRow[] = [];
    const actual = await jsonLines(hit, MAX_CACHE_BYTES, value => {
      if (!header) {
        const meta = value as { schema: string; source: StopIndexData["source"]; reviewedThrough: string };
        if (meta?.schema !== CACHE_SCHEMA || meta.source?.url !== STOP_EXPORT_URL || !stopSnapshotFresh(meta.source, now())
          || !validStopDay(meta.reviewedThrough) || meta.reviewedThrough !== reviewBoundary(meta.source.retrievedAt)
          || !Number.isInteger(meta.source.records) || meta.source.records < 1 || meta.source.records > MAX_ROWS
          || !Number.isInteger(meta.source.rawRows) || meta.source.rawRows > MAX_ROWS
          || !meta.source.excluded || Object.keys(meta.source.excluded).some(key => key !== "invalid_coordinate")
          || !Number.isInteger(meta.source.excluded.invalid_coordinate ?? 0) || (meta.source.excluded.invalid_coordinate ?? 0) < 0
          || meta.source.rawRows !== meta.source.records + (meta.source.excluded.invalid_coordinate ?? 0)
          || !/^[a-f0-9]{64}$/.test(meta.source.metadataSha256 ?? "")) throw new Error("Unusable cached stop metadata");
        if (stopSnapshotFresh(baseline.source, now()) && (Date.parse(meta.source.dataProcessedAt!) < Date.parse(baseline.source.dataProcessedAt)
          || Date.parse(meta.source.dataProcessedAt!) === Date.parse(baseline.source.dataProcessedAt)
          && Date.parse(meta.source.retrievedAt) <= Date.parse(baseline.source.retrievedAt)))
          throw new Error("The bundled edition is newer");
        header = meta;
      } else { if (records.length >= MAX_ROWS) throw new Error("Too many cached stops"); records.push(value as OfficialStopRow); }
    }, hashStream, signal);
    if (actual !== expected || !header) throw new Error("Stop cache checksum mismatch");
    const data: StopIndexData = { schema: "reroute-official-stop-index-v1", source: header.source,
      reviewedThrough: header.reviewedThrough, records };
    if (!stopSnapshotFresh(data.source, now())) return;
    discard(); install(new OfficialStopIndex(data), "edge-cache");
  }
  async function initialize(request: Request) {
    if (initialized) return;
    initializing ??= (async () => {
      const cache = edge(), hashStream = digest(), key = keys(request), signal = AbortSignal.timeout(2500);
      if (cache && hashStream) {
        // Verify this runtime's streaming extension using the known empty
        // digest before allowing a bulk refresh. No source request is needed.
        try {
          const probe = hashStream(); void probe.digest.catch(() => {});
          await abortable(probe.getWriter().close(), signal);
          digestVerified = hex(await abortable(probe.digest, signal)) === "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
        } catch { digestVerified = false; }
        if (digestVerified) try { await restore(cache, key.positive, hashStream, signal); } catch { /* Rebuild in the background; never trust a damaged cache. */ }
        try {
          const hit = await abortable(cache.match(key.cooldown), signal);
          if (hit) {
            const { value } = await smallJson(hit, signal, 1024);
            if (Number.isFinite(value.retryAfter) && value.retryAfter > now() && value.retryAfter <= now() + RETRY_MS)
              retryAfter = value.retryAfter;
          }
        } catch { /* Cache failure keeps the live fallback. */ }
      }
      if (!active && stopSnapshotFresh(baseline.source, now())) try { install(await loadBundled(), "bundled"); } catch { /* A fresh verified runtime edition may still replace a bad bundle. */ }
      // One small metadata observation on first use verifies provider access;
      // an unchanged edition never downloads the bulk export again.
      if (active) nextCheck = 0;
      initialized = true;
    })().finally(() => { initializing = undefined; });
    await initializing;
  }
  async function refresh(request: Request, cache: Cache, hashStream: DigestFactory) {
    const key = keys(request), deadline = options.deadlineMs ?? DEADLINE_MS;
    const overall = AbortSignal.timeout(deadline), signal = AbortSignal.any([overall, AbortSignal.timeout(Math.max(1, deadline - 2000))]);
    try {
      const before = await metadata(fetcher, signal, now());
      metadataCheckedAt = new Date(now()).toISOString();
      // A still-fresh directory satisfies the established 24-hour contract.
      // Observe the publisher but defer bulk acquisition until expiry so the
      // 128 MB isolate never intentionally holds two complete parsed editions.
      if (active && stopSnapshotFresh(active.data.source, now())) {
        nextCheck = Math.max(now() + RETRY_MS, Math.min(now() + 3600_000, expiry(active.data.source) - RETRY_MS)); return;
      }
      if (active) { active = undefined; snapshotOrigin = "none"; discard(); }
      const count = await smallJson(await fetcher(STOP_COUNT_URL, { redirect: "manual", signal }), signal, 32_000);
      const expected = count.value?.total_count;
      if (!Number.isInteger(expected) || expected < 1 || expected > MAX_ROWS || expected > before.total
        || !Array.isArray(count.value?.results) || count.value.results.length) throw new Error("Invalid stop count");
      const records: OfficialStopRow[] = []; let rawRows = 0, excluded = 0;
      const response = await fetcher(STOP_EXPORT_URL, { redirect: "manual", signal, headers: { Accept: "application/x-ndjson, application/json" } });
      const sha256 = await jsonLines(response, MAX_EXPORT_BYTES, value => {
        if (++rawRows > expected) throw new Error("Stop export count mismatch");
        const row = sourceRow(value); if (row) records.push(row); else excluded++;
      }, hashStream, signal);
      if (rawRows !== expected || !records.length) throw new Error("Incomplete stop export");
      const after = await metadata(fetcher, signal, now());
      if (before.processed !== after.processed || before.sha256 !== after.sha256 || before.total !== after.total)
        throw new Error("Stop edition changed during refresh");
      const retrievedAt = new Date(now()).toISOString();
      const reviewedThrough = reviewBoundary(retrievedAt);
      const data: StopIndexData = { schema: "reroute-official-stop-index-v1", source: { url: STOP_EXPORT_URL, retrievedAt,
        dataProcessedAt: before.processed, metadataSha256: before.sha256, sha256, rawRows, records: records.length,
        excluded: excluded ? { invalid_coordinate: excluded } : {} }, reviewedThrough, records };
      records.sort((a, b) => a[0].localeCompare(b[0]));
      const index = new OfficialStopIndex(data);
      const responseToCache = await cacheResponse(data, hashStream, signal, now());
      await abortable(cache.put(key.positive, responseToCache), overall);
      if (!stopSnapshotFresh(data.source, now())) throw new Error("Stop snapshot expired during cache write");
      discard(); install(index, "runtime"); retryAfter = 0;
    } catch {
      retryAfter = now() + RETRY_MS;
      // A separate fixed tiny entry cannot overwrite another isolate's newly
      // verified positive snapshot. No edition-specific keys accumulate.
      if (!overall.aborted) try { await abortable(cache.put(key.cooldown, Response.json({ retryAfter }, {
        headers: { "Cache-Control": `public, max-age=${RETRY_MS / 1000}` },
      })), overall); } catch { /* Per-isolate cooldown still bounds retries. */ }
    }
  }
  async function load(request: Request, background?: Background): Promise<OfficialStopIndex | undefined> {
    if (active && !stopSnapshotFresh(active.data.source, now())) {
      active = undefined; initialized = false; discard(); nextCheck = 0;
      snapshotOrigin = "none";
    }
    await initialize(request);
    const cache = edge(), hashStream = digest();
    // Without durable edge caching or streaming hashing, repeated cold isolates
    // must not fetch the bulk export. The still-fresh bundle or live path works.
    if (background && cache && hashStream && digestVerified && now() >= Math.max(nextCheck, retryAfter)) {
      pending ??= refresh(request, cache, hashStream).finally(() => { pending = undefined; });
      background(pending);
    }
    return active && stopSnapshotFresh(active.data.source, now()) ? active : undefined;
  }
  return { load, status: () => ({ capable: !!edge() && !!digest() && digestVerified, snapshotOrigin, metadataCheckedAt,
    state: pending ? "pending" : retryAfter > now() ? "cooldown" : "idle" }), warm(request: Request, background?: Background) {
    if (background) background(load(request, background).then(() => {}));
  } };
}
