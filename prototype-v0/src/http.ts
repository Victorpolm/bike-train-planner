import { beginTiming, searchTiming } from "./searchTiming.ts";
// AbortController works on browsers that do not yet implement AbortSignal.any/timeout.
// Keep the deadline active while reading the response body, not only its headers.
export async function fetchJson<T>(url: string | URL, signal: AbortSignal | undefined,
  timeoutMs: number, fetcher: typeof fetch = fetch, init: RequestInit = {}): Promise<T> {
  const controller = new AbortController();
  const abort = () => controller.abort(signal?.reason);
  if (signal?.aborted) abort();
  else signal?.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(() => controller.abort(new DOMException("Request timed out", "TimeoutError")), timeoutMs);
  const endTiming = beginTiming(signal, "network");
  try {
    if (controller.signal.aborted) throw controller.signal.reason;
    const response = await fetcher(url, { ...init, signal: controller.signal });
    if (String(url).startsWith("/api/ojp/")) searchTiming(signal)?.serverResponse(response.headers.get("Server-Timing"));
    if (!response.ok) {
      // Status alone is ambiguous: routing services can return HTTP 400 for a
      // timeout as well as a missing path. Bound the diagnostic; the UI never
      // renders raw provider text.
      let detail = "";
      if (response.body) {
        const reader = response.body.getReader(), decoder = new TextDecoder();
        let bytes = 0;
        try {
          while (bytes < 2048) {
            const { value, done } = await reader.read();
            if (done) break;
            const chunk = value.subarray(0, 2048 - bytes);
            detail += decoder.decode(chunk, { stream: true }); bytes += chunk.length;
          }
          detail += decoder.decode();
        } finally { void reader.cancel().catch(() => {}); }
      }
      if (controller.signal.aborted) throw controller.signal.reason;
      throw new HttpError(response.status, detail.trim(), response.headers.get("Retry-After"));
    }
    return await response.json() as T;
  } finally {
    endTiming();
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}
export class HttpError extends Error {
  readonly status: number;
  readonly detail: string;
  readonly retryAfterMs: number | null;
  constructor(status: number, detail = "", retryAfter: string | null = null) {
    super(`Service request failed (HTTP ${status}).`); this.status = status; this.detail = detail;
    const seconds = retryAfter === null ? NaN : Number(retryAfter);
    const delay = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(retryAfter ?? "") - Date.now();
    this.retryAfterMs = Number.isFinite(delay) ? Math.max(0, delay) : null;
  }
}

// BRouter uses HTTP 400 when its worker is interrupted. This is not evidence
// of a disconnected cycling network; retain the existing bounded recovery.
export function routingServiceInterrupted(error: unknown) {
  return error instanceof HttpError && error.status === 400
    && /operation killed by thread[- ]priority[- ]watchdog/i.test(error.detail);
}

export function transientFailure(error: unknown) {
  return error instanceof HttpError ? [408, 429, 500, 502, 503, 504].includes(error.status)
    || routingServiceInterrupted(error)
    || error.status === 400 && /timeout|timed out|time limit/i.test(error.detail)
    : error instanceof Error && ["TimeoutError", "TypeError", "SyntaxError"].includes(error.name);
}

export function waitFor(ms: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  if (ms <= 0) return Promise.resolve();
  const endTiming = beginTiming(signal, "pacing");
  return new Promise<void>((resolve, reject) => {
    const abort = () => { clearTimeout(timer); signal.removeEventListener("abort", abort); reject(signal.reason); };
    const timer = setTimeout(() => { signal.removeEventListener("abort", abort); resolve(); }, ms);
    signal.addEventListener("abort", abort, { once: true });
  }).finally(endTiming);
}
