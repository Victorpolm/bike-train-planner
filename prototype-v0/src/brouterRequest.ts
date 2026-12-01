import { fetchJson } from "./http.ts";
import { beginTiming } from "./searchTiming.ts";

// BRouter's server implementation can terminate its oldest route when the
// worker pool is full. Keep one actual request in flight across comparison, station
// access and editing clients; terrain, transit and the street backup stay
// independent. Ownership includes response-body consumption, not just headers.
// https://github.com/abrensch/brouter/blob/ff7b616df988dbd82c9869368638065a7595b11d/brouter-server/src/main/java/btools/server/RouteServer.java
let queue: Promise<unknown> = Promise.resolve();

export function brouterRequest<T>(url: string, signal: AbortSignal, timeoutMs: number,
  fetcher: typeof fetch, remainingMs: () => number, onStart: () => void): Promise<T> {
  signal.throwIfAborted();
  const stopQueueTiming = beginTiming(signal, "queue");
  let queueTimingDone = false;
  const endQueue = () => { if (!queueTimingDone) { queueTimingDone = true; stopQueueTiming(); } };
  let rejectAbort!: (reason: unknown) => void;
  const cancelled = new Promise<never>((_resolve, reject) => { rejectAbort = reject; });
  const abort = () => { endQueue(); rejectAbort(signal.reason); };
  signal.addEventListener("abort", abort, { once: true });
  const task = queue.then(async () => {
    endQueue();
    signal.throwIfAborted();
    // timeoutMs bounds active HTTP work. The unchanged caller phase budget and
    // abort signal include queue time and keep the whole search deadline binding.
    const allowedMs = Math.min(timeoutMs, remainingMs());
    if (!(allowedMs > 0)) throw new DOMException("The cycling search budget was exhausted while waiting for the service.", "TimeoutError");
    // Queued cancellation/expiry must not count as a provider attempt.
    onStart();
    return fetchJson<T>(url, signal, allowedMs, fetcher);
  });
  // Cancellation of a waiting caller does not release another caller's active
  // slot. Errors release it after its response/fetch has actually settled.
  queue = task.catch(() => undefined);
  return Promise.race([task, cancelled]).finally(() => {
    endQueue(); signal.removeEventListener("abort", abort);
  });
}
