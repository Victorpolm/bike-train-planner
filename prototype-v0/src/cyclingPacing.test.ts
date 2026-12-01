import assert from "node:assert/strict";
import { it, type TestContext } from "node:test";
import { CyclingClient } from "./cyclingClient.ts";
import { haversineKm } from "./routing.ts";

const from = { lat: 47.3, lon: 8.4 }, to = { lat: 47.31, lon: 8.4 };
const settle = () => new Promise<void>(resolve => setImmediate(resolve));
function routeReply() {
  return Response.json({ features: [{ geometry: { type: "LineString", coordinates: [[from.lon, from.lat, 400], [to.lon, to.lat, 400]] },
    properties: { "track-length": haversineKm(from, to) * 1000, "total-time": 300,
      messages: [["Longitude", "Latitude", "WayTags"], [to.lon * 1e6, to.lat * 1e6, "highway=cycleway"]] } }] });
}
function clientWithDelay(t: TestContext, primaryMs: number, controller = new AbortController()) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 10_000 });
  const starts: number[] = [];
  const client = new CyclingClient(controller.signal, async () => {
    starts.push(Date.now());
    if (starts.length === 1) await new Promise(resolve => setTimeout(resolve, primaryMs));
    return routeReply();
  }, 500, false, null, undefined, "fastest", null);
  return { client, starts, controller };
}

it("does not add another half-second after a primary response already exceeded the request-start interval", async t => {
  const { client, starts } = clientWithDelay(t, 1200);
  const task = client.route(from, to);
  await settle();
  assert.deepEqual(starts, [10_000]);
  t.mock.timers.tick(1200); await settle();
  assert.deepEqual(starts, [10_000, 11_200]);
  const route = await task;
  // The two synthetic profiles have identical geometry, so ranking deduplicates
  // them even though both provider requests were performed.
  assert.ok(route); assert.equal(route.alternativesChecked, 1); assert.equal(client.requests, 2);
});

it("waits the remaining interval after a fast primary without overlapping provider requests", async t => {
  const { client, starts } = clientWithDelay(t, 100);
  const task = client.route(from, to);
  await settle();
  t.mock.timers.tick(100); await settle();
  assert.deepEqual(starts, [10_000]);
  t.mock.timers.tick(399); await settle();
  assert.deepEqual(starts, [10_000]);
  t.mock.timers.tick(1); await settle();
  assert.deepEqual(starts, [10_000, 10_500]);
  assert.ok(await task); assert.equal(client.requests, 2);
});

it("cancels during the remaining pacing interval without sending an alternative", async t => {
  const { client, starts, controller } = clientWithDelay(t, 100);
  const task = client.route(from, to), rejected = assert.rejects(task, { name: "AbortError" });
  await settle(); t.mock.timers.tick(100); await settle();
  controller.abort(); await rejected;
  t.mock.timers.tick(1000); await settle();
  assert.deepEqual(starts, [10_000]); assert.equal(client.requests, 1);
});

it("retains the reserved request capacity when a comparison would exhaust the acquisition budget", async t => {
  const { client, starts } = clientWithDelay(t, 1000);
  client.requests = 27;
  const task = client.route(from, to);
  await settle(); t.mock.timers.tick(1000); await settle();
  assert.ok(await task);
  assert.equal(client.requests, 28); assert.deepEqual(starts, [10_000]);
});

it("keeps a provider cooldown binding after the comparison receives 429", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 10_000 });
  let calls = 0;
  const client = new CyclingClient(new AbortController().signal, async () => {
    if (++calls === 1) { await new Promise(resolve => setTimeout(resolve, 1000)); return routeReply(); }
    return new Response("Busy", { status: 429, headers: { "Retry-After": "60" } });
  }, 500, false, null, undefined, "fastest", null);
  const task = client.route(from, to);
  await settle(); t.mock.timers.tick(1000); await settle();
  assert.ok(await task); assert.equal(calls, 2);
  assert.equal(await client.route(from, { ...to, lat: 47.32 }), null);
  assert.equal(calls, 2);
});
