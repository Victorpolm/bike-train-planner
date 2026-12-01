import assert from "node:assert/strict";
import { it } from "node:test";
import { brouterRequest } from "./brouterRequest.ts";
import { CyclingClient } from "./cyclingClient.ts";
import { haversineKm } from "./routing.ts";

const settle = () => new Promise<void>(resolve => setImmediate(resolve));
const request = (signal: AbortSignal, fetcher: typeof fetch, onStart = () => {}, remaining = () => 1000) =>
  brouterRequest<{ ok: boolean }>("https://brouter.de/brouter?test", signal, 1000, fetcher, remaining, onStart);

it("holds the shared BRouter slot until the response body has been consumed", async () => {
  let finishBody!: () => void;
  const calls: string[] = [];
  const first = request(new AbortController().signal, async () => {
    calls.push("first");
    return new Response(new ReadableStream({ start(controller) {
      controller.enqueue(new TextEncoder().encode('{"ok":'));
      finishBody = () => { controller.enqueue(new TextEncoder().encode("true}")); controller.close(); };
    } }));
  });
  await settle();
  const second = request(new AbortController().signal, async () => { calls.push("second"); return Response.json({ ok: true }); });
  await settle();
  assert.deepEqual(calls, ["first"], "Receiving headers must not start a competing provider calculation");
  finishBody();
  assert.deepEqual(await first, { ok: true });
  assert.deepEqual(await second, { ok: true });
  assert.deepEqual(calls, ["first", "second"]);
});

it("rejects a cancelled queued request promptly without reserving an attempt or blocking the next caller", async () => {
  let release!: (response: Response) => void;
  const first = request(new AbortController().signal, async () => new Promise(resolve => { release = resolve; }));
  await settle();
  const abort = new AbortController();
  let attempts = 0, sent = 0;
  const waiting = request(abort.signal, async () => { sent++; return Response.json({ ok: true }); }, () => attempts++);
  const rejected = assert.rejects(waiting, { name: "AbortError" });
  abort.abort();
  await rejected;
  assert.equal(attempts, 0); assert.equal(sent, 0);
  const next = request(new AbortController().signal, async () => { sent++; return Response.json({ ok: true }); });
  release(Response.json({ ok: true }));
  await first; await next;
  assert.equal(attempts, 0); assert.equal(sent, 1);
});

it("rechecks the caller's remaining phase budget after shared queueing", async () => {
  let release!: (response: Response) => void;
  const first = request(new AbortController().signal, async () => new Promise(resolve => { release = resolve; }));
  await settle();
  let remaining = 100, attempts = 0, sent = 0;
  const waiting = request(new AbortController().signal,
    async () => { sent++; return Response.json({ ok: true }); }, () => attempts++, () => remaining);
  const rejected = assert.rejects(waiting, { name: "TimeoutError" });
  remaining = 0;
  release(Response.json({ ok: true }));
  await first; await rejected;
  assert.equal(attempts, 0); assert.equal(sent, 0);
});

it("releases the provider slot after response parsing fails", async () => {
  const failed = request(new AbortController().signal, async () => new Response("invalid JSON"));
  const rejected = assert.rejects(failed, { name: "SyntaxError" });
  const next = request(new AbortController().signal, async () => Response.json({ ok: true }));
  await rejected;
  assert.deepEqual(await next, { ok: true });
});

it("does not release an active provider request merely because its caller was cancelled", async () => {
  const abort = new AbortController();
  let release!: (response: Response) => void, sent = 0;
  // Deliberately non-cooperative transport: ownership still lasts until the
  // response has actually settled, so a late result cannot overlap its successor.
  const first = request(abort.signal, async () => new Promise(resolve => { release = resolve; }));
  const rejected = assert.rejects(first, { name: "AbortError" });
  await settle(); abort.abort(); await rejected;
  const next = request(new AbortController().signal, async () => { sent++; return Response.json({ ok: true }); });
  await settle(); assert.equal(sent, 0);
  release(Response.json({ ok: true }));
  await next; assert.equal(sent, 1);
});

it("prevents comparison and station CyclingClients from competing for BRouter workers", async () => {
  const from = { lat: 47.3781762, lon: 8.54021154 }, to = { lat: 46.806492, lon: 9.258086 };
  const station = { lat: 46.8123, lon: 9.26283 };
  let release!: () => void, active = 0, peak = 0, calls = 0;
  const fetcher: typeof fetch = async input => {
    active++; peak = Math.max(peak, active); calls++;
    const coordinates = new URL(String(input)).searchParams.get("lonlats")!.split("|")
      .map(point => point.split(",").map(Number));
    const [a, b] = coordinates.map(([lon, lat]) => ({ lat, lon }));
    if (calls === 1) await new Promise<void>(resolve => { release = resolve; });
    active--;
    return Response.json({ features: [{ geometry: { type: "LineString", coordinates },
      properties: { "track-length": haversineKm(a, b) * 1000, "total-time": 36000 } }] });
  };
  const signal = new AbortController().signal;
  const comparison = new CyclingClient(signal, fetcher, 0, false);
  const access = new CyclingClient(signal, fetcher, 0, false);
  const direct = comparison.route(from, to);
  await settle();
  const finish = access.route(station, to);
  await settle();
  assert.equal(comparison.requests, 1); assert.equal(access.requests, 0);
  release();
  assert.ok(await direct); assert.ok(await finish);
  assert.equal(peak, 1); assert.equal(calls, 2);
  assert.equal(comparison.requests, 1); assert.equal(access.requests, 1);
});
