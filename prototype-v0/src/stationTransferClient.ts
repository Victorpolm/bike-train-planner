import type { Network } from "./model.ts";
import { transferEndpointKey, transferEndpointQuery, type StaticTransferEndpoint, type TransferEndpointQuery } from "./staticTransfers.ts";

const validDay = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().startsWith(value);
const identifier = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 200;
const seconds = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 86400;
/** Check the untrusted wire shape as well as its exact graph/date/platform key. */
function validEndpoint(value: unknown, query: TransferEndpointQuery): value is StaticTransferEndpoint {
  if (!value || typeof value !== "object") return false;
  const e = value as StaticTransferEndpoint, feed = e.feed;
  if (e.key !== transferEndpointKey(query) || !["matched", "station", "unmapped", "ambiguous", "unavailable"].includes(e.status)
    || e.reason !== undefined && (typeof e.reason !== "string" || e.reason.length > 2000)
    || e.stationId !== undefined && (typeof e.stationId !== "string" || e.stationId.length > 200)
    || e.stationIdentityVerified !== undefined && typeof e.stationIdentityVerified !== "boolean"
    || e.stationIdentityVerified && !identifier(e.stationId)
    || e.stationMaximumSeconds !== undefined && !seconds(e.stationMaximumSeconds)
    || !feed || !identifier(feed.version) || !validDay(feed.validFrom) || !validDay(feed.validThrough) || feed.validThrough < feed.validFrom
    || typeof feed.zipSha256 !== "string" || !/^[a-f0-9]{64}$/.test(feed.zipSha256) || feed.source !== "https://opentransportdata.swiss/en/cookbook/timetable-cookbook/gtfs/"
    || !Number.isInteger(feed.generalRules) || feed.generalRules < 0 || !Number.isInteger(feed.excludedScopedRows) || feed.excludedScopedRows < 0)
    return false;
  if (e.status !== "unavailable" && query.serviceDate && (query.serviceDate < feed.validFrom || query.serviceDate > feed.validThrough)) return false;
  if (e.status === "matched") return identifier(e.id) && !!e.minimums && typeof e.minimums === "object" && !Array.isArray(e.minimums)
    && Object.keys(e.minimums).length <= 180_000 && Object.entries(e.minimums).every(([id, minimum]) => identifier(id) && seconds(minimum));
  if (e.status === "station") return identifier(e.stationId) && seconds(e.stationMaximumSeconds) && e.id === undefined && e.minimums === undefined;
  return e.id === undefined && e.minimums === undefined && e.stationMaximumSeconds === undefined;
}

export class StationTransferClient {
  readonly warnings = new Set<string>();
  private cache = new Map<string, StaticTransferEndpoint>();
  private failed = false;
  private fetcher: typeof fetch;
  constructor(fetcher: typeof fetch = fetch) { this.fetcher = fetcher; }
  fork() { const next = new StationTransferClient(this.fetcher); next.cache = new Map([...this.cache].filter(([, v]) => v.status !== "unavailable")); return next; }
  /** Optional server enrichment cannot suppress a missing or invalid lookup. */
  seed(network: Network, endpoints: unknown): number {
    if (!Array.isArray(endpoints) || endpoints.length > 24 || endpoints.some(e => !e || typeof e.key !== "string")
      || new Set(endpoints.map(e => e.key)).size !== endpoints.length) return 0;
    const queries = new Map<string, TransferEndpointQuery>();
    for (const { leg } of network.edges.values()) if (leg.mode === "transit") for (const end of ["arrival", "departure"] as const) {
      const query = transferEndpointQuery(leg, end); queries.set(transferEndpointKey(query), query);
    }
    let retained = 0;
    for (const value of endpoints) {
      const query = queries.get(value.key);
      // A failed/old-edition enrichment must not poison retries, including fork().
      if (!query?.ref || query.serviceDate && !validDay(query.serviceDate) || !validEndpoint(value, query) || value.status === "unavailable") continue;
      // Preserve the existing per-action cache contract. A repeated, possibly
      // older OJP response must not replace evidence already hydrated here.
      if (this.cache.has(value.key) && this.cache.get(value.key)!.status !== "unavailable") continue;
      this.cache.set(value.key, value); retained++;
    }
    return retained;
  }
  async hydrate(network: Network, signal: AbortSignal): Promise<void> {
    const queries = new Map<string, TransferEndpointQuery>();
    for (const { leg } of network.edges.values()) if (leg.mode === "transit") for (const end of ["arrival", "departure"] as const) {
      const q = transferEndpointQuery(leg, end), key = transferEndpointKey(q);
      if (q.ref && !this.cache.has(key)) queries.set(key, q);
    }
    const all = [...queries.values()];
    for (let offset = 0; offset < all.length; offset += 24) {
      const batch = all.slice(offset, offset + 24);
      try {
        if (this.failed) throw new Error("Unavailable in this search");
        const response = await this.fetcher("/api/station-transfers/v1", { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ endpoints: batch }), signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]) });
        if (!response.ok) throw new Error("Station transfer service failed");
        const data = await response.json() as { endpoints: StaticTransferEndpoint[] };
        if (!Array.isArray(data.endpoints) || data.endpoints.length !== batch.length || data.endpoints.some((e, i) => !validEndpoint(e, batch[i])))
          throw new Error("Incomplete station transfer response");
        data.endpoints.forEach(e => {
          this.cache.set(e.key, e);
          if (e.status === "unavailable" && e.reason) this.warnings.add(e.reason + " Exact OJP times and labelled fallback allowances remain in use.");
        });
      } catch {
        signal.throwIfAborted(); this.failed = true;
        this.warnings.add("The station transfer table could not be loaded. Exact OJP times remain in use; other connections show a timetable default or estimated allowance.");
        batch.forEach(q => this.cache.set(transferEndpointKey(q), { key: transferEndpointKey(q), status: "unavailable" }));
      }
    }
    for (const { leg } of network.edges.values()) if (leg.mode === "transit") {
      leg.stationArrival = this.cache.get(transferEndpointKey(transferEndpointQuery(leg, "arrival")));
      leg.stationDeparture = this.cache.get(transferEndpointKey(transferEndpointQuery(leg, "departure")));
    }
  }
}
