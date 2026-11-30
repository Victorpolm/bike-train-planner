import type { OjpConnections } from "../src/ojp.ts";
import type { TransitLeg } from "../src/routing.ts";
import { transferEndpointKey, transferEndpointQuery, type TransferEndpointQuery } from "../src/staticTransfers.ts";
import { resolveStationTransferBatch, validTransferEndpointQuery, type TransferFeedProvider } from "./stationTransferHandler.ts";

/** One optional batch replaces a client round trip, without weakening hydration. */
export async function enrichConnectionTransfers(data: OjpConnections, provider: TransferFeedProvider): Promise<OjpConnections> {
  const endpoints = new Map<string, TransferEndpointQuery>(), days = new Set<string | undefined>();
  for (const input of data.legs) {
    if (endpoints.size >= 24) break;
    if (input.mode !== "transit") continue;
    const leg: TransitLeg = { ...input, from: input.from.name, to: input.to.name, fromId: input.from.id, toId: input.to.id,
      departure: new Date(input.departure), arrival: new Date(input.arrival), ojp: input.reference };
    for (const end of ["arrival", "departure"] as const) {
      const query = transferEndpointQuery(leg, end), key = transferEndpointKey(query);
      // Match the standalone route's bounds. Uncovered/malformed endpoints are
      // left for the client's normal dated lookup, never assigned a guess.
      if (endpoints.size >= 24 || !validTransferEndpointQuery(query) || endpoints.has(key)
        || days.size >= 2 && !days.has(query.serviceDate)) continue;
      endpoints.set(key, query); days.add(query.serviceDate);
    }
  }
  if (!endpoints.size) return data;
  const stationTransfers = await resolveStationTransferBatch([...endpoints.values()], provider);
  return { ...data, stationTransfers };
}
