import { haversineKm, type Place } from "./routing.ts";
import { selectStations } from "./stationCandidates.ts";
import type { Stop } from "./model.ts";

export type OfficialStopRow = [id: string, sloid: string, name: string, lat: number, lon: number,
  modes: string[], validFrom: string, validThrough: string, country: string];
export type StopIndexData = {
  schema: "reroute-official-stop-index-v1";
  source: { url: string; retrievedAt: string; dataProcessedAt?: string; metadataSha256?: string; sha256: string; rawRows: number; records: number; excluded: Record<string, number> };
  reviewedThrough: string;
  records: OfficialStopRow[];
};
export const validStopDay = (day: string) => /^\d{4}-\d{2}-\d{2}$/.test(day)
  && Number.isFinite(Date.parse(day)) && new Date(day).toISOString().startsWith(day);
export const STOP_SNAPSHOT_MAX_AGE_MS = 24 * 60 * 60_000;
/** A future travel-date window never authorizes serving an old directory edition. */
export function stopSnapshotFresh(source: StopIndexData["source"], now = Date.now()): boolean {
  const retrieved = Date.parse(source.retrievedAt), processed = Date.parse(source.dataProcessedAt ?? "");
  return Number.isFinite(now) && Number.isFinite(retrieved) && Number.isFinite(processed)
    && processed <= retrieved && now >= retrieved
    && now - retrieved < STOP_SNAPSHOT_MAX_AGE_MS && now - processed < STOP_SNAPSHOT_MAX_AGE_MS;
}
export const stopKind = (modes: readonly string[]) => modes.includes("TRAIN") || modes.includes("RACK_RAILWAY") ? "train"
  : modes.includes("TRAM") ? "tram" : modes.includes("BUS") ? "bus" : modes.includes("METRO") ? "metro"
    : modes.includes("BOAT") ? "ship" : modes.some(m => ["CABLE_CAR", "CABLE_RAILWAY", "CHAIRLIFT"].includes(m)) ? "cablecar" : undefined;
export class OfficialStopIndex {
  readonly data: StopIndexData;
  private grid = new Map<string, OfficialStopRow[]>();
  private aliases = new Map<string, OfficialStopRow>();
  private ambiguous = new Set<string>();
  constructor(data: StopIndexData) {
    if (data?.schema !== "reroute-official-stop-index-v1" || !Array.isArray(data.records)
      || data.records.length > 150_000 || data.records.length !== data.source?.records
      || !/^[a-f0-9]{64}$/.test(data.source.sha256) || !Number.isFinite(Date.parse(data.source.retrievedAt))
      || !validStopDay(data.reviewedThrough)) throw new Error("Invalid official stop index");
    this.data = data;
    const ids = new Set<string>();
    for (const row of data.records) {
      if (!Array.isArray(row) || row.length !== 9 || !/^\d{7}$/.test(row[0]) || ids.has(row[0])
        || typeof row[1] !== "string" || row[1].length > 180 || typeof row[2] !== "string" || !row[2] || row[2].length > 250
        || !Number.isFinite(row[3]) || !Number.isFinite(row[4]) || Math.abs(row[3]) > 90 || Math.abs(row[4]) > 180
        || !Array.isArray(row[5]) || row[5].length < 1 || row[5].length > 16
        || row[5].some(m => typeof m !== "string" || !m || m.length > 32)
        || !validStopDay(row[6]) || !validStopDay(row[7]) || row[7] < row[6] || !/^[A-Z]{2}$/.test(row[8]))
        throw new Error("Invalid official service point");
      ids.add(row[0]);
      const key = `${Math.floor(row[3] * 10)},${Math.floor(row[4] * 10)}`;
      const cell = this.grid.get(key);
      if (cell) cell.push(row); else this.grid.set(key, [row]);
      for (const alias of [row[0], row[1]]) {
        if (!alias || this.ambiguous.has(alias)) continue;
        if (this.aliases.has(alias) && this.aliases.get(alias) !== row) { this.aliases.delete(alias); this.ambiguous.add(alias); }
        else this.aliases.set(alias, row);
      }
    }
  }
  resolve(alias: string) { return this.aliases.get(alias); }
  covers(point: Place, fromDay: string, throughDay: string, now = new Date()): boolean {
    const capturedDay = this.data.source.retrievedAt.slice(0, 10), today = now.toISOString().slice(0, 10);
    // This is the Swiss pilot's existing coordinate envelope, not European coverage.
    // Keep future/historical or stale-index queries on live discovery.
    return point.lat >= 45 && point.lat <= 49 && point.lon >= 5 && point.lon <= 11
      && stopSnapshotFresh(this.data.source, +now)
      && validStopDay(fromDay) && validStopDay(throughDay) && fromDay <= throughDay
      && today >= capturedDay && today <= this.data.reviewedThrough
      && fromDay >= capturedDay && throughDay <= this.data.reviewedThrough;
  }
  nearby(point: Place, minutes: number, fromDay: string, throughDay = fromDay, limit = 32): Stop[] {
    if (!Number.isFinite(minutes) || minutes < 0 || minutes > 1440 || !Number.isInteger(limit) || limit < 1 || limit > 64)
      throw new Error("Invalid stop query");
    // Same 15 km/h proximity bound as the unchanged candidate selector.
    const radiusKm = Math.max(.001, minutes / 4), latitude = radiusKm / 110.5;
    const longitude = latitude / Math.max(.05, Math.cos((Math.abs(point.lat) + latitude) * Math.PI / 180));
    const rows: OfficialStopRow[] = [];
    for (let lat = Math.floor((point.lat - latitude) * 10); lat <= Math.floor((point.lat + latitude) * 10); lat++)
      for (let lon = Math.floor((point.lon - longitude) * 10); lon <= Math.floor((point.lon + longitude) * 10); lon++)
        rows.push(...this.grid.get(`${lat},${lon}`) ?? []);
    const selected = point.stopId ? this.resolve(point.stopId) : undefined;
    if (selected && !rows.includes(selected)) rows.push(selected);
    const candidates = rows.filter(r => r[6] <= throughDay && r[7] >= fromDay
      && (r === selected || haversineKm(point, { lat: r[3], lon: r[4] }) <= radiusKm + 1e-9))
      .map(r => ({ id: r[0], name: r[2], lat: r[3], lon: r[4], kind: stopKind(r[5]) }));
    const normalizedPoint = selected ? { ...point, stopId: selected[0] } : point;
    return selectStations(candidates, normalizedPoint, minutes, limit).map(({ id, name, lat, lon, kind }) => ({ id, name, lat, lon, kind }));
  }
}
