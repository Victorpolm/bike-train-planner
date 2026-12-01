import assert from "node:assert/strict";
import { it } from "node:test";
import { readFileSync } from "node:fs";
import { plan, type SearchSession } from "./api.ts";
import { DEFAULT_OPTIONS } from "./model.ts";
import { CyclingClient } from "./cyclingClient.ts";
import { OjpClient } from "./ojpClient.ts";
import { NationalTimetableClient } from "./nationalTimetableClient.ts";

const from = { label: "ETH HG", lat: 47.376427, lon: 8.548112 };
const to = { label: "Stadelhofen", lat: 47.36661115, lon: 8.54848502 };
const primary = JSON.parse(readFileSync(new URL("./fixtures/eth-stadelhofen-2026-10-07/current-primary.json", import.meta.url), "utf8"));
const pending = (signal?: AbortSignal | null) => new Promise<Response>((_resolve, reject) => {
  if (signal?.aborted) reject(signal.reason);
  else signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
});

it("publishes a checked cycling path while an optional alternative is pending and retains it at the search deadline", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const updates: SearchSession[] = [];
  const task = plan(from, to, "baseline", { ...DEFAULT_OPTIONS, cyclingRoutePreference: "simplest" }, new AbortController().signal, () => {}, s => updates.push(s), {
    deadlineMs: 100, gapMs: 0, start: new Date("2026-11-12T12:00:00Z"), fetcher: async (_url, init) => pending(init?.signal),
    cyclingFetcher: async (url, init) => new URL(String(url)).searchParams.get("profile") === "fastbike" ? pending(init?.signal) : Response.json(primary),
  });
  await new Promise(resolve => setImmediate(resolve));
  const early = updates.find(s => s.cyclingComparison);
  t.mock.timers.tick(100);
  const result = await task;
  assert.ok(early?.cyclingComparison, "The primary path must publish before optional work finishes");
  assert.equal(result.searchIncomplete, true);
  assert.equal(result.cyclingStatus, "ready");
  assert.ok(result.cyclingComparison?.routes?.length);
  assert.match(result.cyclingComparison.routes[0].preferenceNote!, /comparison.*incomplete/);
});

it("starts cycling before stalled transit-provider setup can exhaust the search deadline", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(OjpClient, "connect", async (signal: AbortSignal) => { await pending(signal); return null; });
  t.mock.method(NationalTimetableClient, "connect", async () => null);
  const task = plan(from, to, "baseline", DEFAULT_OPTIONS, new AbortController().signal, () => {}, () => {}, {
    deadlineMs: 100, gapMs: 0, start: new Date("2026-11-12T12:00:00Z"), cyclingFetcher: async () => Response.json(primary),
  });
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(100);
  const result = await task;
  assert.ok(result.cyclingComparison);
  assert.equal(result.searchIncomplete, true);
});

it("does not publish unverified primary geometry when its terrain check is interrupted", async () => {
  const abort = new AbortController();
  const client = new CyclingClient(abort.signal, async () => Response.json(primary), 0, false, null, undefined, "simplest", async (_url, init) => pending(init?.signal));
  const task = client.route(from, to);
  const rejected = assert.rejects(task, { name: "AbortError" });
  await new Promise(resolve => setImmediate(resolve));
  abort.abort(); await rejected;
  assert.equal(client.getCached(from, to), null);
});
