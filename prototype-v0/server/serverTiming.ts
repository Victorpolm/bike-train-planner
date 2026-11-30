import { SERVER_COUNTS, SERVER_DURATIONS, type ServerCount, type ServerDuration } from "../src/serverTimingMetrics.ts";

/** One request's bounded aggregate work; never retain keys, URLs or payloads. */
export class ServerTiming {
  private started = performance.now();
  private durations: Partial<Record<ServerDuration, number>> = {};
  private counts: Partial<Record<ServerCount, number>> = {};
  add(metric: ServerDuration, milliseconds: number) {
    if (Number.isFinite(milliseconds) && milliseconds >= 0) this.durations[metric] = (this.durations[metric] ?? 0) + milliseconds;
  }
  count(metric: ServerCount, count = 1) { this.counts[metric] = (this.counts[metric] ?? 0) + count; }
  sync<T>(metric: ServerDuration, operation: () => T): T {
    const start = performance.now();
    try { return operation(); } finally { this.add(metric, performance.now() - start); }
  }
  async measure<T>(metric: ServerDuration, operation: () => Promise<T>): Promise<T> {
    const start = performance.now();
    try { return await operation(); } finally { this.add(metric, performance.now() - start); }
  }
  include(other: ServerTiming) {
    if (other === this) return;
    for (const key of SERVER_DURATIONS) if (other.durations[key] !== undefined) this.add(key, other.durations[key]!);
    for (const key of SERVER_COUNTS) if (other.counts[key] !== undefined) this.count(key, other.counts[key]);
  }
  response(response: Response) {
    this.durations.total = performance.now() - this.started;
    const fields = [
      ...SERVER_DURATIONS.filter(key => this.durations[key] !== undefined).map(key => `rr_${key};dur=${Math.min(300_000, this.durations[key]!).toFixed(2)}`),
      ...SERVER_COUNTS.filter(key => this.counts[key] !== undefined).map(key => `rr_${key};desc="${this.counts[key]}"`),
    ];
    response.headers.set("Server-Timing", fields.join(", "));
    return response;
  }
}
