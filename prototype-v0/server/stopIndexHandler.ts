import packed from "./data/official-stops.json" with { type: "json" };
import { OfficialStopIndex, validStopDay, STOP_SNAPSHOT_MAX_AGE_MS, type StopIndexData } from "../src/stopIndex.ts";

let loaded: Promise<OfficialStopIndex> | undefined;
export const bundledStopMetadata = { source: packed.source, reviewedThrough: packed.reviewedThrough };
/** The refresh loader owns the active index; an expired bundled parse need not
 * remain resident beside its successor. The compressed source stays bundled. */
export function discardBundledStopIndex() { loaded = undefined; }
export function bundledStopIndex(): Promise<OfficialStopIndex> {
  return loaded ??= (async () => {
    let compressed = Uint8Array.from(atob(packed.gzip), c => c.charCodeAt(0));
    const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream("gzip"));
    compressed = new Uint8Array(0);
    const reader = stream.getReader(), chunks: Uint8Array[] = []; let bytes = 0;
    try { for (;;) {
      const next = await reader.read(); if (next.done) break;
      bytes += next.value.byteLength;
      if (bytes > 24_000_000) throw new Error("Stop index exceeds size bound");
      chunks.push(next.value);
    } } finally { await reader.cancel().catch(() => {}); }
    let raw = new Uint8Array(bytes); let offset = 0;
    for (const chunk of chunks) { raw.set(chunk, offset); offset += chunk.byteLength; }
    chunks.length = 0;
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", raw)), n => n.toString(16).padStart(2, "0")).join("");
    if (hash !== packed.payloadSha256) throw new Error("Stop index checksum mismatch");
    let text = new TextDecoder().decode(raw); raw = new Uint8Array(0);
    const data = JSON.parse(text) as StopIndexData; text = "";
    if (JSON.stringify(data.source) !== JSON.stringify(packed.source) || data.reviewedThrough !== packed.reviewedThrough)
      throw new Error("Stop index source mismatch");
    return new OfficialStopIndex(data);
  })().catch(error => { loaded = undefined; throw error; });
}

export async function handleStopIndex(request: Request, load: () => Promise<OfficialStopIndex | undefined> = bundledStopIndex, now = new Date()): Promise<Response> {
  if (request.method !== "GET") return new Response("Method not allowed", { status: 405 });
  const query = new URL(request.url).searchParams;
  const lat = Number(query.get("lat")), lon = Number(query.get("lon")), minutes = Number(query.get("minutes"));
  const from = query.get("from") ?? "", through = query.get("through") ?? from, stopId = query.get("stopId") ?? undefined;
  if (!["lat", "lon", "minutes"].every(k => query.has(k)) || !Number.isFinite(lat) || !Number.isFinite(lon)
    || Math.abs(lat) > 90 || Math.abs(lon) > 180 || !Number.isFinite(minutes) || minutes < 0 || minutes > 1440
    || !validStopDay(from) || !validStopDay(through) || from > through || stopId && (stopId.length > 180 || !/^[a-zA-Z0-9:._-]+$/.test(stopId)))
    return Response.json({ error: "Invalid stop query" }, { status: 400 });
  try {
    const index = await load(), point = { lat, lon, label: "Selected point", stopId };
    if (!index || !index.covers(point, from, through, now)) return Response.json({ coverage: false, reason: "Use live stop discovery for this place, date or stale snapshot." }, { headers: { "Cache-Control": "no-store" } });
    const stops = index.nearby(point, minutes, from, through);
    const remaining = Math.max(0, Math.floor((Math.min(Date.parse(index.data.source.retrievedAt),
      Date.parse(index.data.source.dataProcessedAt!)) + STOP_SNAPSHOT_MAX_AGE_MS - +now) / 1000));
    return Response.json({ coverage: true, stops, source: index.data.source, reviewedThrough: index.data.reviewedThrough,
      identities: stops.map(s => index.resolve(s.id)),
      meaning: "Official service points; no platform, station entrance, timetable, walking link or bicycle-carriage permission is implied." },
      { headers: { "Cache-Control": `private, max-age=${Math.min(300, remaining)}` } });
  } catch {
    return Response.json({ coverage: false, error: "Official stop index is unavailable; use live discovery." }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
