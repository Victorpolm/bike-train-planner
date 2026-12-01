import { formationResult, parseFormation, type FormationEvidence, type FormationReference } from "../src/formation.ts";
import { swissDateTimeInput } from "../src/departure.ts";
import { claimApiCall, coolDownApi, type QuotaEnvironment, type QuotaGate } from "./apiQuota.ts";
import { ServerTiming } from "./serverTiming.ts";

export type FormationEnvironment = QuotaEnvironment & { API_FORMATION_KEY?: string; OJP_FORMATION_KEY?: string };
export const formationKey = (env: FormationEnvironment) => (env.API_FORMATION_KEY?.trim() || env.OJP_FORMATION_KEY?.trim() || "").replace(/^Bearer\s+/i, "").trim();
function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    void promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}
type FormationData = { data: unknown; status: number } | { evidence: FormationEvidence };
type FormationWork = { promise: Promise<FormationData>; controller: AbortController; subscribers: number; settled: boolean; timing: ServerTiming };
async function subscribe(work: FormationWork, signal: AbortSignal) {
  work.subscribers++;
  try { return await abortable(work.promise, signal); }
  finally { if (--work.subscribers === 0 && !work.settled) work.controller.abort(new DOMException("No subscribers remain", "AbortError")); }
}
export function createFormationService(fetcher: typeof fetch = fetch, quota: QuotaGate = claimApiCall, timeoutMs = 6500) {
  const cache = new Map<string, { until: number; data: unknown; status: number }>();
  const pending = new Map<string, FormationWork>();
  let activeKey = "", blockedUntil = 0;
  return async (ref: FormationReference | undefined, env: FormationEnvironment, parentSignal: AbortSignal, timing?: ServerTiming): Promise<FormationEvidence> => {
    const started = performance.now();
    try {
      parentSignal.throwIfAborted();
      if (!ref) return formationResult("not-supported", "Formation data is unavailable for this service: its rail operator, train number or stops are not identified in the timetable.");
      const key = formationKey(env);
      if (!key) return formationResult("missing-key", "Train formation checking is not connected.");
      if (activeKey !== key) {
        for (const work of pending.values()) work.controller.abort(new DOMException("Credentials changed", "AbortError"));
        pending.clear(); cache.clear(); blockedUntil = 0; activeKey = key;
      }
      const today = swissDateTimeInput(new Date()).slice(0, 10), days = (Date.parse(ref.operatingDay) - Date.parse(today)) / 86_400_000;
      if (days < 0 || days > 3) return formationResult("outside-window", "Formation data is available only for today and the next three days. The timetable and operator rules still apply.");
      const route = days === 0 ? "formations_full" : "formations_vehicle_based";
      const url = new URL("https://api.opentransportdata.swiss/formation/v2/" + route);
      url.search = new URLSearchParams({ evu: ref.evu, operationDate: ref.operatingDay, trainNumber: ref.trainNumber }).toString();
      const cacheKey = url.toString(), cached = cache.get(cacheKey);
      if (cached && cached.until > Date.now()) { timing?.count("cache_hits"); return { ...(timing ? timing.sync("parse", () => parseFormation(cached.data, ref)) : parseFormation(cached.data, ref)), providerStatus: cached.status }; }
      if (Date.now() < blockedUntil) return formationResult("unavailable", "The formation provider is temporarily limiting requests. Service and operator rules are shown.");
      let work = pending.get(cacheKey);
      if (work) timing?.count("coalesced");
      else {
        // One provider response can serve several exact boarded sections. Each
        // subscriber still parses/matches its own section and cancels independently.
        if (pending.size >= 4) return formationResult("unavailable", "Formation checks are busy. Timetable and operator rules remain available.");
        const controller = new AbortController(), signal = controller.signal;
        const timer = setTimeout(() => controller.abort(new DOMException("Formation check timed out", "TimeoutError")), timeoutMs);
        const trace = new ServerTiming();
        work = { promise: Promise.resolve({ evidence: formationResult("unavailable", "Formation check pending.") }), controller, subscribers: 0, settled: false, timing: trace };
        const current = work;
        const task = (async (): Promise<FormationData> => {
          const request = async () => {
            await trace.measure("quota", () => quota(env, key, signal, trace));
            signal.throwIfAborted(); trace.count("formation_calls");
            return trace.measure("upstream", async () => {
              const response = await abortable(fetcher(url, { headers: { Authorization: `Bearer ${key}`, Accept: "application/json" }, signal, redirect: "manual" }), signal);
              if (!response.ok || response.status === 204) { await response.body?.cancel(); return { response, raw: undefined }; }
              if (Number(response.headers.get("content-length")) > 2_000_000 || !response.body) throw new Error("Unavailable formation");
              const reader = response.body.getReader(), chunks: Uint8Array[] = []; let size = 0;
              try { for (;;) { const { value, done } = await abortable(reader.read(), signal); if (done) break;
                size += value.length; if (size > 2_000_000) throw new Error("Formation too large"); chunks.push(value); } }
              finally { void reader.cancel().catch(() => {}); }
              const bytes = new Uint8Array(size); let at = 0; for (const chunk of chunks) { bytes.set(chunk, at); at += chunk.length; }
              return { response, raw: new TextDecoder().decode(bytes).split(key).join("[REDACTED]") };
            });
          };
          let result = await request();
          if (route === "formations_full" && [400, 404, 500, 502, 503, 504].includes(result.response.status)) {
            url.pathname = "/formation/v2/formations_stop_based"; result = await request();
          }
          const response = result.response;
          if (response.status === 401 || response.status === 403) return { evidence: formationResult("auth-failed", "The formation API rejected its configured key. Timetable and operator evidence remains available.") };
          if (response.status === 404 || response.status === 204) return { evidence: formationResult("no-data", "The provider has no formation for this dated train. Timetable and operator rules still apply.") };
          if (response.status === 429) { blockedUntil = Date.now() + 60_000; await coolDownApi(env, key); }
          if (!response.ok) return { evidence: { ...formationResult("unavailable", "The formation provider could not supply this train (HTTP " + response.status + "). Timetable and operator rules still apply."), providerStatus: response.status } };
          const parsing = performance.now();
          const data = JSON.parse(result.raw!); trace.add("parse", performance.now() - parsing);
          if (cache.size >= 32) cache.delete(cache.keys().next().value!);
          if (activeKey === key && !signal.aborted) cache.set(cacheKey, { until: Date.now() + 30_000, data, status: response.status });
          return { data, status: response.status };
        })();
        work.promise = task.finally(() => { current.settled = true; clearTimeout(timer); if (pending.get(cacheKey) === current) pending.delete(cacheKey); });
        pending.set(cacheKey, work);
      }
      const result = await subscribe(work, parentSignal).finally(() => timing?.include(work!.timing));
      if ("evidence" in result) return result.evidence;
      return { ...(timing ? timing.sync("parse", () => parseFormation(result.data, ref)) : parseFormation(result.data, ref)), providerStatus: result.status };
    } catch { return formationResult("unavailable", "The formation check could not finish. Timetable and operator rules still apply; try refreshing this service."); }
    finally { timing?.add("formation", performance.now() - started); }
  };
}
