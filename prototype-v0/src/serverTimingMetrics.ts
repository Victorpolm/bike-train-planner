// Only aggregate, non-identifying numbers cross the diagnostic boundary.
export const SERVER_DURATIONS = ["queue", "pacing", "quota", "quota_db", "quota_wait", "upstream", "formation", "parse", "transfers", "total"] as const;
export const SERVER_COUNTS = ["ojp_calls", "formation_calls", "cache_hits", "coalesced", "transfer_endpoints"] as const;
export type ServerDuration = typeof SERVER_DURATIONS[number];
export type ServerCount = typeof SERVER_COUNTS[number];
export type ServerTimingTotals = { responses: number; durations: Partial<Record<ServerDuration, number>>; counts: Partial<Record<ServerCount, number>> };

export function readServerTiming(header: string | null): Omit<ServerTimingTotals, "responses"> | undefined {
  if (!header || header.length > 4096) return undefined;
  const durations: ServerTimingTotals["durations"] = {}, counts: ServerTimingTotals["counts"] = {};
  for (const item of header.split(",").slice(0, 32)) {
    const match = item.trim().match(/^rr_([a-z_]+);(?:dur=([0-9]+(?:\.[0-9]+)?)|desc="([0-9]+)")$/);
    if (!match) continue;
    const value = Number(match[2] ?? match[3]);
    if (!Number.isFinite(value) || value < 0 || value > 300_000) continue;
    if (match[2] !== undefined && SERVER_DURATIONS.includes(match[1] as ServerDuration)) durations[match[1] as ServerDuration] = value;
    if (match[3] !== undefined && SERVER_COUNTS.includes(match[1] as ServerCount) && value <= 1000) counts[match[1] as ServerCount] = value;
  }
  return Object.keys(durations).length || Object.keys(counts).length ? { durations, counts } : undefined;
}
