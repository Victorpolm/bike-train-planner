import assert from "node:assert/strict";
import { it } from "node:test";
import { MutationRevision, RoutingRevisions, markRoutingChanged } from "./routingRevision.ts";
import { DEFAULT_OPTIONS, emptyNetwork } from "./model.ts";
import type { RoutingRequest } from "./routingRequest.ts";

it("revision guard detects nested mutation, dates, identity replacement and map order without serializing", () => {
  const guard = new MutationRevision();
  const state = { evidence: { permission: "unknown" }, date: new Date(0), geometry: [{ lat: 47, lon: 8 }] };
  const map = new Map<string, unknown>([["a", state], ["b", null]]);
  const changes = [() => state.evidence.permission = "prohibited", () => state.date.setTime(1),
    () => state.geometry[0].lat++, () => state.geometry.push({ lat: 48, lon: 8 }),
    () => state.evidence = { ...state.evidence }, () => { const value = map.get("a"); map.delete("a"); map.set("a", value); }];
  for (const change of changes) {
    const before = guard.observe([map]); assert.equal(guard.observe([map]), before);
    change(); assert.notEqual(guard.observe([map]), before);
  }
});

it("revision guard preserves sparse arrays, cycles, nonfinite numbers and exact aliases", () => {
  const guard = new MutationRevision(), value: Record<string, unknown> = { a: undefined, b: NaN };
  value.self = value; const array: unknown[] = [value, undefined];
  const before = guard.observe([array]); assert.equal(guard.observe([array]), before);
  delete array[1]; const hole = guard.observe([array]); assert.notEqual(hole, before);
  array.length = 1; assert.notEqual(guard.observe([array]), hole);
  for (const next of [null, Infinity, -Infinity, -0, 0, "NaN"]) {
    const old = guard.observe([array]); value.b = next; assert.notEqual(guard.observe([array]), old);
  }
  const old = guard.observe([array]); value.other = value; assert.notEqual(guard.observe([array]), old);
});

it("unsupported functions, accessors and prototypes disable reuse without invoking getters", () => {
  const guard = new MutationRevision();
  const accessor = Object.defineProperty({}, "secret", { get() { throw new Error("must not be called"); } });
  assert.equal(guard.observe([accessor]), undefined);
  assert.equal(guard.observe([() => {}]), undefined);
  assert.equal(guard.observe([new URL("https://example.invalid")]), undefined);
  assert.equal(typeof guard.observe([{ normal: true }]), "number");
});

it("formation validity changes invalidate an unchanged graph at both exact clock boundaries", () => {
  const network = emptyNetwork(), checked = Date.parse("2026-11-28T12:00:00Z");
  network.edges.set("train", { id: "train", from: "a", to: "b", leg: {
    mode: "transit", from: "a", to: "b", departure: new Date(checked), arrival: new Date(checked+60_000),
    service: "train", serviceName: "train", direction: null, departurePlatform: null, arrivalPlatform: null,
    bicycleEvidence: { permission: "unknown", source: { title: "test", url: "https://example.invalid", checked: new Date(checked).toISOString() },
      formation: { status: "matched", checked: new Date(checked).toISOString(), message: "test", source: "test" } },
  } });
  const point = { label: "point", lat: 47, lon: 8 };
  const input: RoutingRequest = { network, origin: point, destination: point, start: new Date(checked), options: DEFAULT_OPTIONS, extended: false };
  const revisions = new RoutingRevisions();
  const future = revisions.key(input, checked-60_001);
  const fresh = revisions.key(input, checked-60_000);
  assert.notEqual(future, fresh);
  assert.equal(revisions.key(input, checked+120_000), fresh);
  assert.notEqual(revisions.key(input, checked+120_001), fresh);
  const old = revisions.key(input, checked); markRoutingChanged(network); assert.notEqual(revisions.key(input, checked), old);
});
