import { claimApiCall, coolDownApi, QuotaError, quotaResponse, type QuotaEnvironment, type QuotaGate } from "./apiQuota.ts";
import { waitFor } from "../src/http.ts";
import { fareRequest, fareTripRequest, fareTrips, matchingFareTrip, parseFare, parseFareComparison, retainedFareTrip, type FareTrip } from "./fareProtocol.ts";
import { MAX_FARE_REQUEST_BYTES, verifyFareSources } from "./retainedFare.ts";
import type { FareQuery, OnlineFare } from "../src/onlineFare.ts";
import { providerFailure } from "./providerFailure.ts";
import { EXPERIMENTAL_FARES_ENABLED, EXPERIMENTAL_FARE_NOTICE } from "../src/sourcePolicy.ts";

export type FareEnvironment = QuotaEnvironment & { OJP_FARE_API_KEY?: string; OJP_API_KEY?: string };
const FARE_ENDPOINT = "https://api.opentransportdata.swiss/ojpfare";
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status,
  headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
const stop = (v: unknown) => typeof v === "string" && /^(?:85\d{5}|ch:1:sloid:\d+(?::[\w-]+)*)$/.test(v);
const instant = (v: unknown): v is string => typeof v === "string" && v.length < 40 && /T.*(?:Z|[+-]\d\d:\d\d)$/.test(v) && Number.isFinite(Date.parse(v));
function validFareQuery(v: any): v is FareQuery {
  return v && ["full", "half-fare", "ga"].includes(v.passenger) && typeof v.bicycle === "boolean"
    && (v.age === undefined || Number.isInteger(v.age) && v.age >= 6 && v.age <= 120)
    && (v.travelClass === undefined || ["first", "second"].includes(v.travelClass))
    && Array.isArray(v.segments) && v.segments.length > 0 && v.segments.length <= 8
    && v.segments.every((s: any, i: number) => s && stop(s.from) && stop(s.to) && instant(s.departure) && instant(s.arrival)
      && Date.parse(s.departure) > Date.now() && Date.parse(s.departure) < Date.now() + 180 * 86400000
      && Date.parse(s.arrival) > Date.parse(s.departure) && Date.parse(s.arrival) - Date.parse(v.segments[0].departure) < 86400000
      && (!i || Date.parse(s.departure) >= Date.parse(v.segments[i - 1].arrival))
      && (s.journeyRef === undefined || typeof s.journeyRef === "string" && s.journeyRef.length < 512));
}
async function boundedText(response: Response | Request, max: number) {
  if (Number(response.headers.get("content-length")) > max || !response.body) throw new Error("Invalid response size");
  const reader = response.body.getReader(), chunks: Uint8Array[] = []; let length = 0;
  try { for (;;) { const { done, value } = await reader.read(); if (done) break;
    length += value.length; if (length > max) throw new Error("Response too large"); chunks.push(value);
  } } finally { await reader.cancel().catch(() => {}); }
  const bytes = new Uint8Array(length); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return new TextDecoder().decode(bytes);
}
export function createFareHandler(fetcher: typeof fetch = fetch, pace = 1500, timeoutMs = 50_000, quota: QuotaGate = claimApiCall) {
  const cache = new Map<string, { expires: number; data: OnlineFare }>();
  const pending = new Map<string, Promise<OnlineFare>>();
  let queue: Promise<unknown> = Promise.resolve(), lastCall = 0, blockedUntil = 0;
  const post = (xml: string, key: string, signal: AbortSignal, env: FareEnvironment, endpoint = FARE_ENDPOINT) => {
    const job = queue.then(async () => {
      signal.throwIfAborted();
      if (Date.now() < blockedUntil) throw new Error("Fare service cooling down");
      const pause = Math.max(0, pace - (Date.now() - lastCall));
      await waitFor(pause, signal);
      await quota(env, key, signal);
      signal.throwIfAborted(); lastCall = Date.now();
      const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 15000);
      let phase = "request";
      try {
        // Reject redirects explicitly; never forward credentials to a Location.
        const response = await fetcher(endpoint, { method: "POST", redirect: "manual", signal: AbortSignal.any([signal, controller.signal]),
          headers: { Authorization: "Bearer " + key, "Content-Type": "application/xml", Accept: "application/xml" }, body: xml });
        if (!response.ok) { console.warn("Fare upstream HTTP failure", endpoint === FARE_ENDPOINT ? "ojpfare" : "ojp20", response.status);
          if ([401, 403, 429].includes(response.status)) blockedUntil = Date.now() + 60_000;
          if ([401, 403, 429].includes(response.status)) await coolDownApi(env, key);
          await response.body?.cancel(); throw new Error("Fare service request failed"); }
        phase = "response-body";
        return (await boundedText(response, 8_000_000)).split(key).join("[REDACTED]");
      } catch (error) {
        // Only a fixed exception category is safe to retain in operational logs.
        console.warn("Fare upstream request failed", endpoint === FARE_ENDPOINT ? "ojpfare" : "ojp20",
          phase, providerFailure(error));
        throw error;
      } finally { clearTimeout(timer); }
    });
    queue = job.catch(() => {});
    // Expired visitors do not wait behind other quotes or issue stale requests.
    return new Promise<string>((resolve, reject) => {
      const aborted = () => reject(signal.reason);
      signal.addEventListener("abort", aborted, { once: true });
      if (signal.aborted) aborted();
      job.then(resolve, reject).finally(() => signal.removeEventListener("abort", aborted));
    });
  };
  return async (request: Request, env: FareEnvironment): Promise<Response> => {
    const path = new URL(request.url).pathname;
    const key = env.OJP_FARE_API_KEY?.trim().replace(/^Bearer\s+/i, "").trim();
    if (path === "/api/fares/status" && request.method === "GET") return json({ available: !!key, environment: "test" });
    if (path !== "/api/fares/quote") return json({ error: "Not found" }, 404);
    if (request.method !== "POST") return json({ error: "Use POST" }, 405);
    if (request.headers.get("origin") && request.headers.get("origin") !== new URL(request.url).origin) return json({ error: "Origin not allowed" }, 403);
    if (!request.headers.get("content-type")?.startsWith("application/json")) return json({ error: "Use JSON" }, 415);
    if (!key) return json({ error: "Online fare service is not connected." }, 503);
    let query: FareQuery;
    try { query = JSON.parse(await boundedText(request, MAX_FARE_REQUEST_BYTES)); } catch { return json({ error: "Invalid request" }, 400); }
    if (!validFareQuery(query)) return json({ error: "A future, complete Swiss transit itinerary is required." }, 400);
    const tripKey = env.OJP_API_KEY?.trim().replace(/^Bearer\s+/i, "").trim();
    let retained: FareTrip[] | undefined;
    if (query.sources !== undefined) {
      try { retained = await verifyFareSources(query.sources, tripKey ?? ""); }
      catch { return json({ error: "The retained itinerary could not be verified. Please search again." }, 400); }
    }
    const traveller = { age: query.age ?? 30, travelClass: query.travelClass ?? "second", passenger: query.passenger };
    const id = JSON.stringify([query.segments, traveller, query.bicycle, query.sources?.map(s => s.id)]), cached = cache.get(id);
    if (cached && cached.expires > Date.now()) return json(cached.data);
    if (pending.has(id)) {
      try { return json(await pending.get(id)); } catch (error) { if (error instanceof QuotaError) return quotaResponse(error); throw error; }
    }
    // Bound queue growth when several cards or visitors request prices at once.
    if (pending.size >= 4 || Date.now() < blockedUntil) {
      const response = json({ error: "Fare service busy; try again shortly." }, 429);
      response.headers.set("Retry-After", String(Math.max(5, Math.ceil((blockedUntil - Date.now()) / 1000))));
      return response;
    }
    // A small shared queue admits concurrent visitors; upstream calls remain
    // strictly serialized and paced. Bound each visitor below the client's 60s.
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(timeoutMs)]);
    const work = (async (): Promise<OnlineFare> => {
      const data: OnlineFare = { status: "unavailable", passenger: null, bicycle: null, checked: new Date().toISOString(), environment: "test", traveller };
      try {
        let trip: FareTrip | undefined;
        if (retained) {
          const selected = retainedFareTrip(retained, query.segments);
          if (!selected) return { ...data, reason: "The retained service legs or connecting transfer could not be verified for this itinerary." };
          trip = selected.trip; data.itinerarySource = selected.source;
        } else {
          // Compatibility for public-timetable/older results without OJP data.
          // Never fall back here after retained data failed validation.
          const trips = fareTrips(await post(fareTripRequest(query.segments), tripKey || key, signal, env,
            tripKey ? "https://api.opentransportdata.swiss/ojp20" : FARE_ENDPOINT));
          trip = matchingFareTrip(trips, query.segments); data.itinerarySource = "lookup";
        }
        if (!trip) return { ...data, reason: "No exact itinerary match; no substitute route was priced." };
        // Echo the submitted identities only after matching the selected trip;
        // every passenger alternative shares this exact scope and traveller.
        data.segments = query.segments;
        if (query.passenger !== "ga") {
          try {
            const comparison = parseFareComparison(await post(fareRequest(trip, query.passenger, traveller.age, traveller.travelClass), key, signal, env), trip, traveller.age < 16 ? "full" : query.passenger, traveller.travelClass, traveller.age);
            data.passenger = comparison.baseline; data.passengerAlternatives = comparison.alternatives;
          } catch (error) { if (error instanceof QuotaError) throw error; /* Preserve a possible bicycle quote. */ }
        }
        if (query.bicycle) {
          try { data.bicycle = parseFare(await post(fareRequest(trip, "bicycle"), key, signal, env), trip, "bicycle"); } catch (error) { if (error instanceof QuotaError) throw error; /* Unknown remains explicit. */ }
        }
        const complete = (query.passenger === "ga" || data.passenger) && (!query.bicycle || data.bicycle);
        data.status = complete ? "quoted" : data.passenger || data.bicycle ? "partial" : "unavailable";
        if (!complete) data.reason = "No eligible fare covering the whole transit itinerary was returned for every traveller.";
      } catch (error) {
        if (error instanceof QuotaError) throw error;
        console.warn("Fare itinerary lookup failed");
        data.reason = "The online fare service could not complete this check.";
      }
      if (signal.aborted) data.reason = "The online fare check timed out or was cancelled. Please try again.";
      return data;
    })();
    pending.set(id, work);
    try {
      const data = await work;
      if (cache.size >= 64) cache.delete(cache.keys().next().value!);
      cache.set(id, { expires: Date.now() + (data.status === "unavailable" ? 30_000 : 300_000), data });
      return json(data);
    } catch (error) {
      if (error instanceof QuotaError) return quotaResponse(error);
      return json({ error: "Online fare unavailable." }, 502);
    } finally { pending.delete(id); }
  };
}
const experimentalHandler = createFareHandler();
export const handleFare: ReturnType<typeof createFareHandler> = (request, env) =>
  EXPERIMENTAL_FARES_ENABLED ? experimentalHandler(request, env)
    : Promise.resolve(json({ error: EXPERIMENTAL_FARE_NOTICE }, 503));
