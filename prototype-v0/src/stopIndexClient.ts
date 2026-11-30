import { fetchJson } from "./http.ts";
import type { Place } from "./routing.ts";
import type { Stop } from "./model.ts";
import { stopSnapshotFresh, type OfficialStopRow, type StopIndexData } from "./stopIndex.ts";

export class OfficialStopClient {
  readonly evidence = new Map<string, OfficialStopRow>();
  source?: StopIndexData["source"];
  private cache = new Map<string, Promise<Stop[] | null>>();
  private cacheSources = new Map<string, StopIndexData["source"]>();
  private fetcher: typeof fetch;
  private signal: AbortSignal;
  private clock: () => number;
  constructor(signal: AbortSignal, fetcher: typeof fetch = fetch, clock = () => Date.now()) { this.signal = signal; this.fetcher = fetcher; this.clock = clock; }
  fork(signal: AbortSignal) { return new OfficialStopClient(signal, this.fetcher, this.clock); }
  nearby(point: Place, maxMinutes: number, fromDay: string, throughDay = fromDay): Promise<Stop[] | null> {
    this.signal.throwIfAborted();
    const query = new URLSearchParams({ lat: String(point.lat), lon: String(point.lon), minutes: String(maxMinutes), from: fromDay, through: throughDay });
    if (point.stopId) query.set("stopId", point.stopId);
    const key = query.toString(), cached = this.cache.get(key);
    if (cached) return cached.then(result => {
      const source = this.cacheSources.get(key);
      return result && source && stopSnapshotFresh(source, this.clock()) ? result : null;
    });
    const task = (async () => {
      try {
        const reply = await fetchJson<{ coverage?: boolean; stops?: Stop[]; source?: StopIndexData["source"]; identities?: OfficialStopRow[] }>(
          "/api/stops/v1?" + key, this.signal, 3000, this.fetcher);
        if (!reply.coverage || !Array.isArray(reply.stops) || !reply.stops.length || reply.stops.length > 64 || !reply.source
          || !stopSnapshotFresh(reply.source, this.clock()) || !/^[a-f0-9]{64}$/.test(reply.source.sha256) || reply.stops.some(s => !/^\d{7}$/.test(s.id) || typeof s.name !== "string"
            || !Number.isFinite(s.lat) || !Number.isFinite(s.lon) || Math.abs(s.lat) > 90 || Math.abs(s.lon) > 180)) return null;
        this.source = reply.source;
        this.cacheSources.set(key, reply.source);
        for (const row of reply.identities ?? []) if (Array.isArray(row) && row.length === 9) this.evidence.set(row[0], row);
        return reply.stops;
      } catch { this.signal.throwIfAborted(); return null; }
    })();
    this.cache.set(key, task);
    void task.then(result => { if (result === null) this.cache.delete(key); }, () => this.cache.delete(key));
    return task;
  }
}
