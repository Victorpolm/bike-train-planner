import assert from "node:assert/strict";
import { it } from "node:test";
import { readFileSync } from "node:fs";
import { plan, type SearchSession } from "./api.ts";
import { DEFAULT_OPTIONS } from "./model.ts";
import { KNOWN_PLACES } from "./places.ts";
import { haversineKm, type Place } from "./routing.ts";
import { CyclingClient } from "./cyclingClient.ts";
import { cyclingKey, samePlace, zeroCycling } from "./cycling.ts";
import { solveRoutingRequest, type RoutingRequest } from "./routingRequest.ts";
import type { SolverWorkerPort } from "./routingExecutor.ts";

const start = new Date("2026-11-29T10:22:00+01:00");
const time = (minutes: number) => new Date(+start + minutes * 60_000).toISOString();
const station = (point: Place) => ({ id: point.stopId, name: point.label, coordinate: { x: point.lat, y: point.lon } });
const section = (from: Place, to: Place, departure: number, arrival: number, category = "IC") => ({
  journey: { category, number: "1", operator: "SBB" },
  departure: { station: station(from), departure: time(departure) },
  arrival: { station: station(to), arrival: time(arrival) },
});
const pending = (signal?: AbortSignal | null) => new Promise<Response>((_resolve, reject) => {
  if (signal?.aborted) reject(signal.reason);
  else signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
});
const flush = () => new Promise<void>(resolve => setImmediate(resolve));

it("queries selected Zürich HB and Laax stops before stalled nearby discovery", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const from = KNOWN_PLACES.find(point => point.stopId === "8503000")!;
  const to = KNOWN_PLACES.find(point => point.stopId === "8509786")!;
  const calls: string[] = [], snapshots: number[] = [];
  const task = plan(from, to, "baseline", { ...DEFAULT_OPTIONS, bicycleScope: "allow-uncertain" },
    new AbortController().signal, () => {}, session => snapshots.push(session.baseline.journeys.length), {
      start, gapMs: 0, deadlineMs: 100,
      fetcher: async (input, init) => {
        const url = new URL(String(input)); calls.push(url.pathname);
        return url.pathname.endsWith("connections") ? Response.json({ connections: [{ sections: [section(from, to, 10, 100)] }] })
          : pending(init?.signal);
      },
      cyclingFetcher: async () => new Response("no track found", { status: 400 }),
    });
  await flush();
  const first = calls[0], early = snapshots.some(count => count > 0);
  t.mock.timers.tick(100);
  const result = await task;
  assert.ok(first.endsWith("connections"), "Selected stops must not wait for nearby lookup");
  assert.ok(early, "The selected-stop journey should publish while later discovery is blocked");
  assert.ok(calls.some(path => path.endsWith("locations")), "Nearby alternatives still get their discovery pass");
  assert.ok(result.baseline.journeys.length);
  assert.equal(result.searchIncomplete, true);
});

it("discovers neighboring stops after an empty selected-stop pair without caching the seed as a complete pool", async () => {
  const from = { label: "Fixture origin", stopId: "fixture-a", kind: "bus", lat: 47, lon: 9 };
  const neighbor = { label: "Fixture neighbor", stopId: "fixture-c", kind: "bus", lat: 47.001, lon: 9 };
  const to = { label: "Fixture destination", stopId: "fixture-b", kind: "bus", lat: 47.4, lon: 9.5 };
  const calls: URL[] = [];
  const result = await plan(from, to, "baseline", { ...DEFAULT_OPTIONS, bicycleScope: "allow-uncertain", maxWalkingMinutes: 0,
    maxAccessMinutes: 5, maxEgressMinutes: 0, maxBikeMinutes: 5 }, new AbortController().signal, () => {}, () => {}, {
    start, gapMs: 0,
    fetcher: async input => {
      const url = new URL(String(input)); calls.push(url);
      if (url.pathname.endsWith("locations")) return Response.json({ stations: [{ ...station(neighbor), icon: "bus" }] });
      return Response.json({ connections: url.searchParams.get("from") === neighbor.stopId
        ? [{ sections: [section(neighbor, to, 10, 40, "B")] }] : [] });
    },
    cyclingFetcher: async input => {
      const [a, b] = new URL(String(input)).searchParams.get("lonlats")!.split("|").map(pair => {
        const [lon, lat] = pair.split(",").map(Number); return { lat, lon };
      });
      const km = haversineKm(a, b);
      // Synthetic geometry isolates acquisition order, not live route quality.
      return Response.json({ features: [{ geometry: { type: "LineString", coordinates: [[a.lon, a.lat, 400], [b.lon, b.lat, 400]] },
        properties: { "track-length": km * 1000, "total-time": km / 15 * 3600 } }] });
    },
  });
  assert.ok(calls[0].pathname.endsWith("connections"));
  assert.equal(calls[0].searchParams.get("from"), from.stopId);
  assert.ok(calls.some(url => url.pathname.endsWith("locations")));
  assert.ok(calls.some(url => url.searchParams.get("from") === neighbor.stopId));
  assert.ok(result.baseline.journeys.some(journey => journey.originStation.id === neighbor.stopId));
});

const from = { label: "Bern", stopId: "8507000", kind: "train", lat: 46.949, lon: 7.439 };
const exit = { label: "Fixture train exit", stopId: "8500001", kind: "train", lat: 47.376427, lon: 8.548112 };
const to = { label: "Stadelhofen", stopId: "8503004", kind: "train", lat: 47.36661115, lon: 8.54848502 };
const primary = JSON.parse(readFileSync(new URL("./fixtures/eth-stadelhofen-2026-10-07/current-primary.json", import.meta.url), "utf8"));
const mixedOptions = { ...DEFAULT_OPTIONS, cyclingRoutePreference: "simplest" as const, bicycleScope: "allow-uncertain" as const,
  maxAccessMinutes: 30, maxEgressMinutes: 30, maxBikeMinutes: 30 };
function dependencies(directTransit: boolean) {
  return {
    start, gapMs: 0, deadlineMs: 100,
    fetcher: (async input => {
      const url = new URL(String(input));
      if (!url.pathname.endsWith("connections")) return Response.json({ stations: [] });
      const legs = [section(from, exit, 10, 60)];
      if (directTransit && url.searchParams.get("to") === to.stopId) legs.push(section(exit, to, 65, 100, "B"));
      return Response.json({ connections: [{ sections: legs }] });
    }) as typeof fetch,
    cyclingFetcher: (async (input, init) => {
      const url = new URL(String(input));
      if (url.searchParams.get("lonlats")?.startsWith(`${exit.lon},${exit.lat}|`))
        return url.searchParams.get("profile") === "fastbike" ? pending(init?.signal) : Response.json(primary);
      return new Response("no track found", { status: 400 });
    }) as typeof fetch,
  };
}

for (const directTransit of [false, true]) it(`publishes the validated ${directTransit ? "rail-probe" : "observed"} cycling finish before its optional alternative and retains it at the deadline`, async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const snapshots: SearchSession[] = [];
  const task = plan(from, to, "baseline", mixedOptions, new AbortController().signal, () => {}, session => snapshots.push(session), dependencies(directTransit));
  await flush();
  const early = snapshots.some(session => session.baseline.journeys.some(journey => journey.destinationStation.id === exit.stopId));
  t.mock.timers.tick(100);
  const result = await task;
  assert.ok(early, "The checked cycling finish must be solved before optional comparison completes");
  assert.ok(result.baseline.journeys.some(journey => journey.destinationStation.id === exit.stopId));
  assert.equal(result.searchIncomplete, true);
  assert.equal(result.cyclingClient?.failureKinds.size, 0);
});

it("handles cancellation of a pending primary-ready Worker refresh without publishing its late reply", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let blocked: HeldWorker | undefined, lateReply: (() => void) | undefined;
  class HeldWorker implements SolverWorkerPort {
    onmessage: SolverWorkerPort["onmessage"] = null;
    onerror: SolverWorkerPort["onerror"] = null;
    onmessageerror: SolverWorkerPort["onmessageerror"] = null;
    terminated = false;
    postMessage(message: { id: number; request: RoutingRequest }) {
      const clone = structuredClone(message), handler = this.onmessage;
      const reply = () => handler?.({ data: { id: clone.id, calculation: solveRoutingRequest(clone.request) } } as MessageEvent);
      if ([...clone.request.network.cycling?.values() ?? []].some(route => route?.points.length)) {
        blocked = this; lateReply = reply;
      } else queueMicrotask(reply);
    }
    terminate() { this.terminated = true; }
  }
  const previous = Object.getOwnPropertyDescriptor(globalThis, "Worker"), snapshots: number[] = [];
  try {
    Object.defineProperty(globalThis, "Worker", { configurable: true, value: HeldWorker });
    const task = plan(from, to, "baseline", mixedOptions, new AbortController().signal, () => {},
      session => snapshots.push(session.baseline.journeys.length), dependencies(false));
    await flush();
    const started = !!blocked;
    t.mock.timers.tick(100);
    const result = await task;
    assert.ok(started, "Primary readiness must have requested a scoped Worker calculation");
    assert.equal(blocked?.terminated, true);
    assert.equal(result.baseline.journeys.length, 0, "An interrupted calculation is not a completed candidate");
    const count = snapshots.length;
    lateReply?.(); await flush();
    assert.equal(snapshots.length, count);
    assert.equal(result.cyclingClient?.failureKinds.size, 0);
  } finally {
    if (previous) Object.defineProperty(globalThis, "Worker", previous);
    else Reflect.deleteProperty(globalThis, "Worker");
  }
});

it("checks an untried short destination finish before distant origin cycling while retaining the later origin check", async () => {
  const near = { label: "Fixture near-destination bus stop", stopId: "fixture-near", kind: "bus", lat: 47.3668, lon: 8.55 };
  const signal = new AbortController().signal, cycling = new CyclingClient(signal);
  const checked: string[] = [], publications: string[] = [];
  cycling.route = async (a, b, onReady) => {
    if (samePlace(a, b)) return zeroCycling(a, b);
    const key = cyclingKey(a, b), cached = cycling.routes.get(key);
    if (cached) return cached;
    const fromId = a.id ?? a.stopId, toId = b.id ?? b.stopId;
    checked.push(`${fromId}:${toId}`);
    // Controlled durations distinguish the useful finish from the long approach.
    // Unlimited walking keeps distant candidates admissible; no distance prune.
    const minutes = fromId === near.stopId && toId === to.stopId ? 10
      : fromId === exit.stopId && toId === to.stopId ? 45 : 120;
    const route = { ...zeroCycling(a, b), minutes, ridingSeconds: minutes * 60, distanceKm: haversineKm(a, b) };
    cycling.routes.set(key, route); onReady?.(route); return route;
  };
  const result = await plan(from, to, "baseline", { ...mixedOptions, maxWalkingMinutes: "unlimited" }, signal, () => {}, session => {
    for (const journey of session.baseline.journeys) publications.push(journey.destinationStation.id);
  }, {
    start, gapMs: 0, cyclingClient: cycling,
    fetcher: async input => {
      const url = new URL(String(input));
      if (!url.pathname.endsWith("connections")) return Response.json({ stations: [] });
      if (url.searchParams.get("to") === exit.stopId)
        return Response.json({ connections: [{ sections: [section(from, exit, 10, 60)] }] });
      return Response.json({ connections: [
        { sections: [section(from, exit, 10, 60), section(exit, to, 65, 100, "B")] },
        { sections: [section(from, exit, 10, 60), section(exit, near, 65, 70, "B")] },
      ] });
    },
    cyclingFetcher: async () => new Response("no track found", { status: 400 }),
  });
  const finish = checked.indexOf(`${near.stopId}:${to.stopId}`), approach = checked.indexOf(`${from.stopId}:${exit.stopId}`);
  assert.ok(finish >= 0, "Already-checked rail links and the destination must not consume every untried slot");
  assert.ok(approach > finish, "A direct origin boarding lets a useful destination finish run first");
  assert.ok(publications.includes(near.stopId));
  assert.ok(result.baseline.journeys.some(journey => journey.destinationStation.id === near.stopId));
});
