import { bundledTransferData, type TransferData } from "./transferFeeds.ts";
import { transferEndpointKey, type StaticTransferEndpoint, type TransferEndpointQuery } from "../src/staticTransfers.ts";

export type TransferFeedProvider = (day?: string) => Promise<TransferData>;
export function validTransferEndpointQuery(q: unknown): q is TransferEndpointQuery {
  if (!q || typeof q !== "object") return false;
  const value = q as TransferEndpointQuery;
  return typeof value.ref === "string" && !!value.ref && value.ref.length <= 160
    && (value.stopId === undefined || typeof value.stopId === "string" && value.stopId.length <= 160)
    && (value.serviceDate === undefined || typeof value.serviceDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value.serviceDate)
      && Number.isFinite(Date.parse(value.serviceDate)) && new Date(value.serviceDate).toISOString().startsWith(value.serviceDate))
    && (value.platformChanged === undefined || typeof value.platformChanged === "boolean")
    && (value.platform === undefined || typeof value.platform === "string" && value.platform.length <= 40);
}

const indexes = new WeakMap<TransferData, ReturnType<typeof prepare>>();
function prepare(data: TransferData) {
  const ids = new Map<string, number>(), originals = new Map<string, number[]>(), stations = new Map<string, number[]>();
  const append = (map: Map<string, number[]>, key: string, value: number) => { const values = map.get(key) ?? []; values.push(value); map.set(key, values); };
  data.stops.forEach((s, i) => { ids.set(s[0], i); if (s[1] && s[1] !== s[0]) append(originals, s[1], i); if (s[2]) append(stations, s[2], i); });
  const rules = new Map<number, Record<string, number>>(), stationMaximums = new Map<string, number>();
  for (const [from, to, seconds] of data.rules) {
    const row = rules.get(from) ?? {}; row[data.stops[to][0]] = seconds; rules.set(from, row);
    const station = data.stops[from][2];
    if (station && station === data.stops[to][2])
      stationMaximums.set(station, Math.max(stationMaximums.get(station) ?? 0, seconds));
  }
  return { feed: data.feed, stops: data.stops, ids, originals, stations, rules, stationMaximums };
}
const platform = (s: string) => s.trim().replace(/\s+/g, "").toUpperCase();
const matchesPlatform = (actual: string, wanted: string) => platform(actual) === wanted || !!wanted && platform(actual).split("/").includes(wanted);
function resolve(query: TransferEndpointQuery, data: ReturnType<typeof prepare>): StaticTransferEndpoint {
  const key = transferEndpointKey(query);
  let verifiedStation = "";
  const missing = (status: "unmapped" | "ambiguous"): StaticTransferEndpoint => ({ key, status, feed: data.feed,
    ...(verifiedStation ? { stationId: verifiedStation, stationIdentityVerified: true } : {}) });
  const rowAt = (id: string) => { const i = data.ids.get(id); return i === undefined ? undefined : data.stops[i]; };
  const exact = rowAt(query.ref), graph = query.stopId ? rowAt(query.stopId) : undefined;
  // IDs come from the supplied DIDOK/original_stop_id columns, never SLOID arithmetic or name similarity.
  const originalStations = new Set((data.originals.get(query.ref) ?? []).map(i => data.stops[i][2]).filter(Boolean));
  const refDidok = exact?.[2] || (data.stations.has(query.ref) ? query.ref : originalStations.size === 1 ? [...originalStations][0] : "");
  const graphDidok = graph?.[2] || (query.stopId && data.stations.has(query.stopId) ? query.stopId : "");
  if (refDidok && graphDidok && refDidok !== graphDidok) return missing("unmapped");
  // Country/station identity does not require a unique platform. Keep the
  // official reference join even when transfer-time resolution is ambiguous.
  // A graph node alone must never rescue an unknown provider reference.
  verifiedStation = refDidok;
  const didok = refDidok || graphDidok;
  let candidates: number[];
  const code = platform(query.platform ?? "");
  if (exact && exact[5] !== "1" && exact[4] && !query.platformChanged) {
    candidates = [data.ids.get(exact[0])!, ...data.originals.get(exact[1]) ?? []];
    candidates = [...new Set(candidates)].filter(i => !code || matchesPlatform(data.stops[i][4], code));
    if (!code) candidates = [data.ids.get(exact[0])!];
  } else {
    candidates = didok ? data.stations.get(didok) ?? [] : data.originals.get(query.ref) ?? [];
    candidates = candidates.filter(i => data.stops[i][5] !== "1" && matchesPlatform(data.stops[i][4], code));
  }
  // Aggregate only an identified station without a platform. Never rescue an
  // unknown SLOID, a contradictory station, or an explicit unmatched platform.
  const stationMaximumSeconds = !code && didok && (query.ref === didok || exact && !exact[4] || !exact && originalStations.size === 1)
    ? data.stationMaximums.get(didok) : undefined;
  if (candidates.length !== 1) return stationMaximumSeconds !== undefined
    ? { key, status: "station", stationId: didok, stationMaximumSeconds, feed: data.feed }
    : missing(candidates.length ? "ambiguous" : "unmapped");
  const i = candidates[0];
  return { key, status: "matched", id: data.stops[i][0], stationId: data.stops[i][2], stationMaximumSeconds,
    minimums: data.rules.get(i) ?? {}, feed: data.feed };
}
/** The HTTP route and OJP enrichment use exactly the same dated resolver. */
export async function resolveStationTransferBatch(endpoints: TransferEndpointQuery[], provider: TransferFeedProvider = bundledTransferData): Promise<StaticTransferEndpoint[]> {
  if (!Array.isArray(endpoints) || !endpoints.length || endpoints.length > 24 || !endpoints.every(validTransferEndpointQuery))
    throw new Error("Invalid endpoints");
  const days = [...new Set(endpoints.map(q => q.serviceDate))];
  if (days.length > 2) throw new Error("At most two operating dates per batch");
  const loaded = new Map<string | undefined, ReturnType<typeof prepare>>();
  for (const day of days) {
    const data = await provider(day); let prepared = indexes.get(data);
    if (!prepared) { prepared = prepare(data); indexes.set(data, prepared); }
    loaded.set(day, prepared);
  }
  return endpoints.map(q => {
    const data = loaded.get(q.serviceDate)!;
    if (q.serviceDate && (q.serviceDate < data.feed.validFrom || q.serviceDate > data.feed.validThrough))
      return { key: transferEndpointKey(q), status: "unavailable", feed: data.feed,
        reason: `The available station transfer table is valid ${data.feed.validFrom} to ${data.feed.validThrough}; this connection is outside that period.` };
    return resolve(q, data);
  });
}

export async function handleStationTransfers(request: Request, provider: TransferFeedProvider = bundledTransferData): Promise<Response> {
  const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
  if (request.method !== "POST") return json({ error: "Use POST" }, 405);
  try {
    const raw = await request.text();
    if (raw.length > 8192) return json({ error: "Request too large" }, 413);
    const { endpoints } = JSON.parse(raw) as { endpoints: TransferEndpointQuery[] };
    if (!Array.isArray(endpoints) || !endpoints.length || endpoints.length > 24 || !endpoints.every(validTransferEndpointQuery)) return json({ error: "Invalid endpoints" }, 400);
    const days = [...new Set(endpoints.map(q => q.serviceDate))];
    if (days.length > 2) return json({ error: "At most two operating dates per batch" }, 400);
    return json({ endpoints: await resolveStationTransferBatch(endpoints, provider) });
  } catch { return json({ error: "Station transfer lookup unavailable" }, 503); }
}
