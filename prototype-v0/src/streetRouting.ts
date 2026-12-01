import { fetchJson, HttpError, waitFor } from "./http.ts";
import { beginTiming } from "./searchTiming.ts";
import type { Point } from "./routing.ts";

let queue: Promise<unknown> = Promise.resolve(), nextRequest = 0;

// One queue for every use of the FOSSGIS service, including the bicycle backup.
// Its published policy allows at most one request per second.
export function streetRoute(mode: "bike" | "foot", from: Point, to: Point, signal: AbortSignal,
  timeoutMs: number, fetcher: typeof fetch = fetch): Promise<unknown> {
  const coordinates = `${from.lon},${from.lat};${to.lon},${to.lat}`;
  const url = `https://routing.openstreetmap.de/routed-${mode}/route/v1/driving/${coordinates}?overview=full&geometries=geojson&steps=true`;
  return streetRequest(url, signal, timeoutMs, fetcher);
}

/** Candidate lookup only: a nearby bicycle-graph edge does not establish a
 * reachable walking approach or a bicycle-suitable onward route. FOSSGIS
 * disables hints, so callers validate returned coordinates instead. */
export function nearestCyclingAccess(point: Point, radiusMetres: number, signal: AbortSignal,
  timeoutMs: number, fetcher: typeof fetch = fetch): Promise<unknown> {
  const params = new URLSearchParams({ number: "6", radiuses: String(radiusMetres), generate_hints: "false" });
  const url = `https://routing.openstreetmap.de/routed-bike/nearest/v1/driving/${point.lon},${point.lat}?${params}`;
  return streetRequest(url, signal, timeoutMs, fetcher);
}

/** Only explicit graph/path absence is a failed candidate. An arbitrary HTTP
 * 400, a timeout or a busy service is not evidence of inaccessible ground. */
export function streetRouteUnavailable(error: unknown): boolean {
  if (!(error instanceof HttpError) || error.status !== 400) return false;
  try { return ["NoRoute", "NoSegment"].includes(JSON.parse(error.detail)?.code); }
  catch { return false; }
}

function streetRequest(url: string, signal: AbortSignal, timeoutMs: number, fetcher: typeof fetch): Promise<unknown> {
  const deadline = Date.now() + timeoutMs;
  const endQueue = beginTiming(signal, "queue");
  const task = queue.then(async () => {
    endQueue();
    signal.throwIfAborted();
    const started = Date.now(), delay = Math.max(0, nextRequest - started);
    if (delay >= deadline - started) throw new DOMException("The street routing request budget was exhausted.", "TimeoutError");
    await waitFor(delay, signal);
    nextRequest = Date.now() + 1000;
    try {
      const data = await fetchJson(url, signal, Math.max(1, deadline - Date.now()), fetcher);
      signal.throwIfAborted();
      return data;
    } catch (error) {
      if (error instanceof HttpError && error.status === 429) nextRequest = Date.now() + Math.max(error.retryAfterMs ?? 60_000, 1000);
      throw error;
    }
  }).finally(endQueue);
  queue = task.catch(() => undefined);
  return task;
}
