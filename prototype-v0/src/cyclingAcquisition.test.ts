import assert from "node:assert/strict";
import { it } from "node:test";
import { CyclingClient, type CyclingAcquisitionPolicy } from "./cyclingClient.ts";
import { haversineKm, type Point } from "./routing.ts";
import { TLM_ROADS } from "./swisstopo.ts";

const from = { lat: 47.3, lon: 8.4 }, to = { lat: 47.31, lon: 8.4 };
const middle = { lat: 47.33, lon: 8.42 };
const deferAll: CyclingAcquisitionPolicy = { shouldCheckTerrain: () => false };
function reply(points: Point[]) {
  const km = points.slice(1).reduce((sum, p, i) => sum + haversineKm(points[i], p), 0);
  return Response.json({ features: [{ geometry: { type: "LineString", coordinates: points.map(p => [p.lon, p.lat, 400]) },
    properties: { "track-length": km * 1000, "total-time": km / 25 * 3600,
      messages: [["Longitude", "Latitude", "WayTags"], ...points.slice(1).map(p => [p.lon * 1e6, p.lat * 1e6, "highway=cycleway bicycle=yes"])] } }] });
}
function fixture(useCache = false) {
  const counts = { cycling: 0, terrain: 0 };
  const cycling: typeof fetch = async input => {
    counts.cycling++;
    return reply(new URL(String(input)).searchParams.get("profile") === "fastbike" ? [from, to] : [from, middle, to]);
  };
  const terrain: typeof fetch = async () => {
    counts.terrain++;
    return Response.json({ features: [], complete: false, checkedAt: "2026-11-29T00:00:00Z" });
  };
  const create = (signal = new AbortController().signal) => new CyclingClient(signal, cycling, 0, useCache, null,
    { flatSpeedKmh: 25, electricAssist: false }, "fastest", terrain);
  return { counts, cycling, terrain, create };
}

it("still acquires a shorter alternative when a complete-journey bound defers the primary terrain check", async () => {
  const { counts, create } = fixture(), client = create();
  const route = await client.route(from, to, undefined, { shouldCheckTerrain: raw => raw.distanceKm < 2 });
  assert.ok(route); assert.ok(route.distanceKm < 2);
  assert.deepEqual(counts, { cycling: 2, terrain: 1 });
  assert.equal(client.candidateRoutes.get(route.id)?.length, 1);
  assert.equal(client.deferredLinks().length, 1);
  assert.equal(client.failedLinks.size, 0); assert.equal(client.warnings.size, 0);
});

it("reconsiders stored raw paths after a better timetable prefix without repeating either provider request", async () => {
  const { counts, create } = fixture(), client = create();
  let admitted = false;
  const policy = { shouldCheckTerrain: () => admitted };
  assert.equal(await client.route(from, to, undefined, policy), null);
  assert.deepEqual(counts, { cycling: 2, terrain: 0 });
  assert.equal(client.getCached(from, to), null);
  assert.equal(client.routes.size, 0); assert.equal(client.failedLinks.size, 0);
  assert.equal(client.candidateRoutes.size, 0); assert.equal(client.acquisitionCandidates.size, 0);
  admitted = true;
  const route = await client.route(from, to, undefined, policy);
  assert.ok(route); assert.equal(client.candidateRoutes.get(route.id)?.length, 2);
  assert.deepEqual(counts, { cycling: 2, terrain: 2 });
  assert.deepEqual(client.deferredLinks(), []);
});

it("an ordinary route call checks deferred alternatives even when one positive path is already cached", async () => {
  const { counts, create } = fixture(), client = create();
  const first = await client.route(from, to, undefined, { shouldCheckTerrain: raw => raw.distanceKm < 2 });
  assert.ok(first); assert.deepEqual(counts, { cycling: 2, terrain: 1 });
  const complete = await client.route(from, to);
  assert.ok(complete); assert.deepEqual(counts, { cycling: 2, terrain: 2 });
  assert.equal(client.candidateRoutes.get(complete.id)?.length, 2);
  assert.equal(client.deferredLinks().length, 0);
});

it("does not share a partially deferred candidate pool with another search or a fork", async () => {
  const { counts, create } = fixture(true), first = create();
  assert.ok(await first.route(from, to, undefined, { shouldCheckTerrain: raw => raw.distanceKm < 2 }));
  const fork = first.fork(new AbortController().signal);
  assert.equal(fork.getCached(from, to), null);
  assert.equal(await fork.route(from, to, undefined, deferAll), null);
  assert.deepEqual(counts, { cycling: 4, terrain: 1 });
  const second = create();
  assert.ok(await second.route(from, to));
  assert.deepEqual(counts, { cycling: 6, terrain: 3 });
});

it("preserves the checked path and deferred raw alternatives together for an explicit identical-request continuation", async () => {
  const { counts, create } = fixture(), first = create();
  const checked = await first.route(from, to, undefined, { shouldCheckTerrain: raw => raw.distanceKm < 2 });
  assert.ok(checked);
  const continuation = first.fork(new AbortController().signal, true);
  assert.equal(continuation.getCached(from, to), checked);
  assert.equal(continuation.deferredLinks().length, 1);
  const complete = await continuation.route(from, to);
  assert.ok(complete); assert.deepEqual(counts, { cycling: 2, terrain: 2 });
  assert.equal(continuation.candidateRoutes.get(complete.id)?.length, 2);
  assert.equal(continuation.deferredLinks().length, 0);
  assert.equal(first.deferredLinks().length, 1, "The previous session is not mutated by continuation acquisition");
});

it("does not coalesce a scoped null into a concurrent ordinary route request", async () => {
  const f = fixture();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let first = true;
  const client = new CyclingClient(new AbortController().signal, async (...args) => {
    if (first) { first = false; await gate; }
    return f.cycling(...args);
  }, 0, false, null, { flatSpeedKmh: 25, electricAssist: false }, "fastest", f.terrain);
  const scoped = client.route(from, to, undefined, deferAll);
  const ordinary = client.route(from, to);
  release();
  assert.equal(await scoped, null);
  assert.ok(await ordinary);
  assert.deepEqual(f.counts, { cycling: 2, terrain: 2 });
});

it("validates exact endpoint access before applying the terrain-acquisition predicate", async () => {
  const { create, counts } = fixture(), client = create();
  let predicates = 0;
  const wrongStart = { ...from, lat: from.lat - .001 };
  assert.equal(await client.route(wrongStart, to, undefined, { shouldCheckTerrain: () => { predicates++; return false; } }), null);
  assert.equal(predicates, 0); assert.equal(counts.terrain, 0);
  assert.equal(client.deferredLinks().length, 0);
  assert.ok(client.failureKinds.has("off-network"));
});

it("keeps an official restriction discovered on reconsideration as a checked route failure", async () => {
  const f = fixture();
  const client = new CyclingClient(new AbortController().signal, f.cycling, 0, false, null,
    { flatSpeedKmh: 25, electricAssist: false }, "fastest", async (_input, init) => {
      const { points } = JSON.parse(String(init?.body)) as { points: Point[] };
      return Response.json({ features: [{ id: "closed", layer: TLM_ROADS,
        lines: [points.map(p => [p.lon, p.lat])], attributes: { verkehrsbeschraenkung: "2000" } }],
      complete: false, checkedAt: "2026-11-29T00:00:00Z" });
    });
  assert.equal(await client.route(from, to, undefined, deferAll), null);
  assert.equal(await client.route(from, to), null);
  assert.equal(client.deferredLinks().length, 0);
  assert.ok(client.failureKinds.has("no-route"));
  assert.equal(client.getCached(from, to), null);
});

it("does not expose deferred raw geometry when reconsideration is aborted during its terrain check", async () => {
  const f = fixture(), abort = new AbortController();
  const client = new CyclingClient(abort.signal, f.cycling, 0, false, null,
    { flatSpeedKmh: 25, electricAssist: false }, "fastest", async (_input, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal!.reason), { once: true });
    }));
  assert.equal(await client.route(from, to, undefined, deferAll), null);
  let ready = false;
  const task = client.route(from, to, () => { ready = true; });
  const rejected = assert.rejects(task, { name: "AbortError" });
  await new Promise(resolve => setImmediate(resolve)); abort.abort(); await rejected;
  assert.equal(ready, false); assert.equal(client.getCached(from, to), null);
  assert.equal(client.candidateRoutes.size, 0);
});

it("checks a selected alternative with a mapped walking approach only once when terrain coverage is partial", async () => {
  const f = fixture(), anchor = { ...from, lat: from.lat + .001 };
  const client = new CyclingClient(new AbortController().signal, async input => {
    f.counts.cycling++;
    return reply(new URL(String(input)).searchParams.get("profile") === "fastbike" ? [anchor, to] : [from, middle, to]);
  }, 0, false, async () => Response.json({ code: "Ok", routes: [{ distance: haversineKm(from, anchor) * 1000,
    duration: 120, geometry: { type: "LineString", coordinates: [[from.lon, from.lat], [anchor.lon, anchor.lat]] },
    legs: [{ steps: [{ mode: "walking" }] }] }] }), { flatSpeedKmh: 25, electricAssist: false }, "fastest", f.terrain);
  const route = await client.route(from, to);
  assert.ok(route?.endpointWalking?.start);
  assert.equal(route.topoCheck?.status, "partial");
  assert.equal(f.counts.terrain, 2, "One check per distinct candidate; no repeated partial check of the selected path");
});

it("does not restart terrain work after the shared cycling phase allowance has been spent", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 10_000 });
  const f = fixture();
  const client = new CyclingClient(new AbortController().signal, async (...args) => {
    // Advancing the request clock exercises the phase bound independently of
    // the enclosing search's abort signal and per-request timeout timers.
    t.mock.timers.tick(150_001);
    return f.cycling(...args);
  }, 0, false, null, { flatSpeedKmh: 25, electricAssist: false }, "fastest", f.terrain);
  assert.equal(await client.route(from, to, undefined, deferAll), null);
  assert.equal(client.deferredLinks().length, 1);
  assert.equal(await client.route(from, to), null);
  assert.deepEqual(f.counts, { cycling: 1, terrain: 0 });
  assert.ok(client.failureKinds.has("limit"));
  assert.equal(client.failedLinks.size, 0);
});
