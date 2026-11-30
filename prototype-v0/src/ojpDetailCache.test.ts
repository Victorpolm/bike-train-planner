import assert from "node:assert/strict";
import { it } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { createOjpTripInfoChecker } from "./ojpClient.ts";
import { HttpError } from "./http.ts";
import type { OjpDetails, OjpReference } from "./ojp.ts";

const ref = (id = "dated-service"): OjpReference => ({ journeyRef: id, operatingDay: "2026-11-29",
  fromRef: "A", toRef: "B", fromOrder: 1, toOrder: 2, departure: "2026-11-29T09:22:00Z",
  arrival: "2026-11-29T10:22:00Z", bikeFiltered: false, attributes: [] });
const data: OjpDetails = { checked: "2026-11-29T09:00:00Z", rule: { permission: "unknown", basis: "unassessed",
  bikeReservation: "unknown", notes: [], attributes: [] } };
function heldProvider() {
  const requests: { resolve: (response: Response) => void; reject: (error: Error) => void; signal?: AbortSignal | null }[] = [];
  const fetcher: typeof fetch = (_url, init) => new Promise((resolve, reject) => requests.push({ resolve, reject, signal: init?.signal }));
  return { requests, fetcher };
}

it("shares a detail check beyond its old 15-second cache expiry and reuses the completed result", async () => {
  let now = 0; const provider = heldProvider(), check = createOjpTripInfoChecker(provider.fetcher, () => now);
  const first = check(ref()); now = 20_000;
  const second = check(ref()); assert.equal(provider.requests.length, 1);
  provider.requests[0].resolve(Response.json(data));
  assert.deepEqual(await first, data); assert.deepEqual(await second, data);
  now = 34_999; assert.deepEqual(await check(ref()), data); assert.equal(provider.requests.length, 1);
  now = 35_000; const refreshed = check(ref()); assert.equal(provider.requests.length, 2);
  provider.requests[1].resolve(Response.json({ ...data, checked: "2026-11-29T09:01:00Z" }));
  assert.equal((await refreshed).checked, "2026-11-29T09:01:00Z");
});

it("a slow failed shared check releases ownership and cannot erase the following successful retry", async () => {
  let now = 0; const provider = heldProvider(), check = createOjpTripInfoChecker(provider.fetcher, () => now);
  const first = check(ref()); now = 20_000; const second = check(ref());
  const failed = Promise.all([assert.rejects(first, /offline/), assert.rejects(second, /offline/)]);
  provider.requests[0].reject(Error("offline")); await failed;
  const retry = check(ref()); assert.equal(provider.requests.length, 2);
  provider.requests[1].resolve(Response.json(data)); await retry; await nextTurn();
  assert.deepEqual(await check(ref()), data); assert.equal(provider.requests.length, 2);
});

it("cancelling one detail subscriber does not cancel a shared check or cache its failure", async () => {
  const provider = heldProvider(), check = createOjpTripInfoChecker(provider.fetcher), controller = new AbortController();
  const first = check(ref(), controller.signal), second = check(ref()); controller.abort();
  await assert.rejects(first, { name: "AbortError" }); assert.equal(provider.requests[0].signal?.aborted, false);
  provider.requests[0].resolve(Response.json(data)); assert.deepEqual(await second, data);
  assert.deepEqual(await check(ref()), data); assert.equal(provider.requests.length, 1);
});

it("bounds distinct pending details without evicting owners or blocking fresh result hits", async () => {
  const provider = heldProvider(), check = createOjpTripInfoChecker(provider.fetcher);
  const cached = check(ref("cached")); provider.requests[0].resolve(Response.json(data)); await cached;
  const pending = Array.from({ length: 64 }, (_, i) => check(ref(`pending-${i}`)));
  await assert.rejects(check(ref("overflow")), error => error instanceof HttpError && error.status === 429);
  assert.deepEqual(await check(ref("cached")), data);
  const shared = check(ref("pending-0")); assert.equal(provider.requests.length, 65);
  provider.requests.slice(1).forEach(request => request.resolve(Response.json(data)));
  await Promise.all([...pending, shared]);
  const resumed = check(ref("overflow")); provider.requests.at(-1)!.resolve(Response.json(data)); await resumed;
  assert.equal(provider.requests.length, 66);
});

it("keeps operating day and exact boarded section in the detail reuse key", async () => {
  let calls = 0;
  const check = createOjpTripInfoChecker(async () => { calls++; return Response.json(data); });
  await check(ref());
  await check({ ...ref(), operatingDay: "2026-11-30" });
  await check({ ...ref(), toRef: "C" });
  await check({ ...ref(), arrival: "2026-11-29T10:23:00Z" });
  await check(ref()); assert.equal(calls, 4);
});

it("rejects an already cancelled subscriber even when cancellation happens during request creation", async () => {
  const first = new AbortController(); first.abort(); let calls = 0;
  const check = createOjpTripInfoChecker(async () => { calls++; return Response.json(data); });
  await assert.rejects(check(ref(), first.signal), { name: "AbortError" }); assert.equal(calls, 0);
  const second = new AbortController();
  const immediateAbort = createOjpTripInfoChecker(async () => { second.abort(); return Response.json(data); });
  await assert.rejects(immediateAbort(ref(), second.signal), { name: "AbortError" });
  await nextTurn(); assert.deepEqual(await immediateAbort(ref()), data);
});
