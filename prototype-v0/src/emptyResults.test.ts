import assert from "node:assert/strict";
import { it } from "node:test";
import { cyclingKey, zeroCycling } from "./cycling.ts";
import { explainEmptyResults, endpointLimitReasons, type EmptyInput } from "./emptyResults.ts";
import { DEFAULT_OPTIONS, emptyNetwork, solve } from "./model.ts";
import { withoutWalkingLimit } from "./walking.ts";

function fixture(bike = 40, walk = 0): EmptyInput {
  const origin = { label: "Home", lat: 47, lon: 8 }, destination = { label: "Work", lat: 47.03, lon: 8 };
  const a = { id: "A", name: "A", lat: 47.01, lon: 8 }, b = { id: "B", name: "B", ...destination };
  const start = new Date("2026-11-11T08:00:00Z"), network = emptyNetwork();
  network.cycling = new Map([[cyclingKey(origin, a), { ...zeroCycling(origin, a), ridingSeconds: bike * 60,
    minutes: bike + walk, connectorMinutes: walk, source: "BRouter" }]]);
  network.stops.set(a.id, a); network.stops.set(b.id, b);
  network.edges.set("train", { id: "train", from: a.id, to: b.id, leg: { mode: "transit", from: "A", to: "B", fromId: a.id, toId: b.id,
    fromPoint: a, toPoint: b, departure: new Date(+start + 120 * 60000), arrival: new Date(+start + 150 * 60000), service: "IR Test",
    serviceName: null, direction: null, departurePlatform: null, arrivalPlatform: null } });
  return { network, origin, destination, start, mode: "baseline", options: { ...DEFAULT_OPTIONS,
    bicycleScope: "allow-uncertain", maxBikeMinutes: 30, maxAccessMinutes: 30, maxEgressMinutes: 30, maxWalkingMinutes: 30 } };
}
for (const [bike, walk, reason] of [[40, 0, "cycling-limit"], [10, 40, "walking-limit"], [40, 40, "combined-limits"]] as const) {
  it(`identifies ${reason} only with an otherwise eligible complete checked journey`, () => {
    const input = fixture(bike, walk), before = JSON.stringify(input.options);
    assert.equal(solve(input.network, input.origin, input.destination, input.start, input.options, input.mode).journeys.length, 0);
    assert.equal(explainEmptyResults(input)[0].code, reason);
    assert.equal(JSON.stringify(input.options), before);
  });
}
it("keeps missing paths and service failures distinct from cycling limits", () => {
  const input = fixture(); input.network.cycling!.clear();
  const reasons = explainEmptyResults({ ...input, incomplete: true, failures: ["service", "off-network"] });
  assert.deepEqual(reasons.map(r => r.code), ["incomplete", "service", "paths"]);
});
it("does not infer the global cause from a relaxed path that still misses its train", () => {
  const input = fixture(200); input.network.cycling!.values().next().value!.from = { ...input.origin };
  const reasons = explainEmptyResults(input);
  assert.ok(!reasons.some(r => r.code === "cycling-limit"));
  assert.ok(reasons.some(r => r.code === "endpoint-access"), "Local endpoint evidence must stay locally qualified");
});
it("explains cycling minimums without changing upper bounds", () => {
  const input = fixture(10); input.options.minBikeMinutes = 20;
  assert.equal(explainEmptyResults(input)[0].code, "cycling-minimum");
});
it("labels early access failures with walking evidence even before stops enter the timetable graph", () => {
  const input = fixture(10, 40); input.network.stops.clear();
  const reasons = endpointLimitReasons(input);
  assert.match(reasons[0].detail, /40 min walking\/pushing/);
  assert.doesNotMatch(reasons[0].detail, /at least .* min riding/);
});
it("does not invent a time-limit explanation when nothing could be checked", () => {
  const input = fixture(); input.network.cycling!.clear(); input.network.edges.clear();
  assert.equal(explainEmptyResults(input)[0].code, "unknown");
});
it("distinguishes the journey horizon from a removed walking allowance", () => {
  const input = fixture(10, 90); input.options = { ...withoutWalkingLimit(input.options), horizonMinutes: 60 };
  const reasons = endpointLimitReasons(input);
  assert.match(reasons[0].detail, /90 min walking\/pushing.*60-minute journey time window/);
  assert.doesNotMatch(reasons[0].detail, /your limit is|Increase the relevant allowance/);
  assert.ok(!explainEmptyResults(input).some(r => r.code === "walking-limit" || r.code === "combined-limits"));
});
