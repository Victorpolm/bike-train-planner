import assert from "node:assert/strict";
import { it } from "node:test";
import { plan, type PlanDependencies, type SearchSession } from "./api.ts";
import { DEFAULT_OPTIONS, metrics, type ModelMode, type Options } from "./model.ts";
import { OjpClient } from "./ojpClient.ts";
import { CyclingClient } from "./cyclingClient.ts";
import { cyclingKey, samePlace, zeroCycling } from "./cycling.ts";
import { bicyclePermission } from "./bicyclePermission.ts";
import { journeyClock } from "./journeyClock.ts";
import { recommend } from "./recommendations.ts";
import { haversineKm, type Place } from "./routing.ts";
import type { OjpLeg } from "./ojp.ts";
import type { CarriageRule } from "./bicycleCarriage.ts";

// Synthetic timetables on the reported geography isolate acquisition coverage;
// they are not representations of an actual scheduled service or street path.
const from: Place = { label: "Zürich HB", stopId: "8503000", kind: "train", lat: 47.3781762, lon: 8.54021154 };
const to: Place = { label: "Laax GR, posta", stopId: "8509786", kind: "bus", lat: 46.806492, lon: 9.258086 };
const chur: Place = { label: "Chur", stopId: "8509000", kind: "train", lat: 46.85354, lon: 9.52866 };
const rail: Place = { label: "Fixture rail exit", stopId: "fixture-rail", kind: "train", lat: 47.2, lon: 8.9 };
const near: Place = { label: "Fixture Laax exit", stopId: "fixture-finish", kind: "bus", lat: 46.8034, lon: 9.25727 };
const neighbor: Place = { label: "Fixture origin neighbor", stopId: "fixture-neighbor", kind: "bus", lat: from.lat + .001, lon: from.lon };
const start = new Date("2026-11-29T22:50:00+01:00");
const time = (minutes: number) => new Date(+start + minutes * 60_000).toISOString();
const stop = (p: Place) => ({ id: p.stopId!, name: p.label, lat: p.lat, lon: p.lon });
const station = (p: Place) => ({ ...stop(p), coordinate: { x: p.lat, y: p.lon }, icon: p.kind });
const rule = (permission: CarriageRule["permission"]): CarriageRule => ({ permission, bikeReservation: "not-required",
  basis: permission === "unknown" ? "unassessed" : "service-rule", attributes: [], notes: [] });
function leg(a: Place, b: Place, departure: number, arrival: number, category: string, permission: CarriageRule["permission"] = "allowed"): OjpLeg {
  const service = `${category} fixture ${a.stopId}-${b.stopId}`;
  return { mode: "transit", from: stop(a), to: stop(b), departure: time(departure), arrival: time(arrival), category, service,
    operator: "Fixture operator", serviceName: null, direction: null, departurePlatform: null, arrivalPlatform: null,
    rule: rule(permission), reference: { journeyRef: service, operatingDay: "2026-11-29", fromRef: a.stopId!, toRef: b.stopId!,
      fromOrder: 1, toOrder: 2, departure: time(departure), arrival: time(arrival) } };
}
const baseOptions: Options = { ...DEFAULT_OPTIONS, cyclingPace: { flatSpeedKmh: 25, electricAssist: false },
  maxBikeMinutes: 30, maxAccessMinutes: 30, maxEgressMinutes: 30, maxWalkingMinutes: "unlimited" };
function fixture() {
  const events: string[] = [];
  const state = { permission: "allowed" as CarriageRule["permission"], direct: true, initialFinish: true,
    completeElevation: true, neighborWalking: 0 };
  const cycling = (signal: AbortSignal): CyclingClient => {
    const client = new CyclingClient(signal);
    client.route = async (a, b, ready) => {
      if (samePlace(a, b)) return zeroCycling(a, b);
      const key = cyclingKey(a, b), cached = client.routes.get(key);
      if (cached) return cached;
      const aId = a.id ?? a.stopId, bId = b.id ?? b.stopId;
      events.push(`cycle:${aId}:${bId}`);
      const short = aId === near.stopId && bId === to.stopId;
      const approach = aId === from.stopId && bId === neighbor.stopId;
      const riding = short && state.initialFinish ? 5 : approach ? 3 : 45;
      const walking = approach ? state.neighborWalking : 0, km = haversineKm(a, b);
      const route = { ...zeroCycling(a, b), points: [a, b], minutes: riding + walking, ridingSeconds: riding * 60,
        pushingSeconds: walking * 60, distanceKm: km, ascentM: state.completeElevation ? 0 : null,
        elevationCoverage: Number(state.completeElevation), elevation: state.completeElevation
          ? [{ distanceM: 0, elevationM: 500 }, { distanceM: km * 1000, elevationM: 500 }] : [] };
      client.routes.set(key, route); ready?.(route); return route;
    };
    client.fork = nextSignal => {
      const next = cycling(nextSignal);
      for (const [key, route] of client.routes) next.routes.set(key, route);
      return next;
    };
    return client;
  };
  const signal = new AbortController().signal;
  const ojp = new OjpClient(signal, async (input, init) => {
    const body = JSON.parse(String(init?.body));
    if (String(input).endsWith("trip-info")) return Response.json({ checked: time(0), rule: rule(state.permission) });
    if (!body.from) return Response.json({ checked: time(0), rule: rule(state.permission) });
    events.push(`query:${body.from.id}:${body.to.id}`);
    const legs = body.from.id === neighbor.stopId
      ? [leg(neighbor, near, 10 + state.neighborWalking, 50 + state.neighborWalking, "IR")]
      : body.to.id === chur.stopId ? [leg(from, chur, 10, 60, "IR")]
      : body.to.id === rail.stopId ? [leg(from, rail, 10, 30, "IR")]
      : [leg(from, chur, 10, 60, "IR"), leg(from, rail, 10, 30, "IR"),
        leg(chur, near, 70, 95, "B", state.permission),
        ...state.direct ? [leg(chur, to, 70, 110, "B", state.permission)] : []];
    return Response.json({ checked: time(0), warnings: [], legs });
  });
  const dependencies: PlanDependencies = { start, gapMs: 0, cyclingClient: cycling(signal), ojpClient: ojp,
    cyclingFetcher: async () => new Response("no track found", { status: 400 }),
    fetcher: async input => {
      const url = new URL(String(input));
      if (!url.pathname.endsWith("locations")) return Response.json({});
      events.push("nearby");
      return Response.json({ stations: Number(url.searchParams.get("x")) > 47.3 ? [station(neighbor)] : [] });
    } };
  const run = (extra: Partial<PlanDependencies> = {}, options: Options = baseOptions,
    publish: (s: SearchSession) => void = () => {}, origin = from, destination = to, mode: ModelMode = "baseline") =>
    plan(origin, destination, mode, options, signal, () => {}, publish, { ...dependencies, ...extra });
  return { state, events, run };
}
const selected = (s: SearchSession) => recommend(s.confirmed?.baseline.journeys ?? [], s.baseline.journeys,
  s.allTransit?.baseline.journeys ?? [], s.options).proposals;
const earliest = (s: SearchSession) => Math.min(...s.baseline.journeys.map(j => +journeyClock(j).arrival));

it("finishes an explicit initial search after its short finish and two rail probes, with confirmed requested cards", async () => {
  const f = fixture(), result = await f.run({ acquisitionDepth: "initial" });
  assert.equal(result.acquisitionDepth, "initial"); assert.equal(result.moreAlternativesAvailable, true);
  assert.notEqual(result.searchIncomplete, true); assert.equal(result.timing?.status, "complete");
  assert.deepEqual(f.events.filter(e => e.startsWith("query:")), [
    `query:${from.stopId}:${to.stopId}`, `query:${from.stopId}:${chur.stopId}`, `query:${from.stopId}:${rail.stopId}`]);
  assert.ok(f.events.includes(`cycle:${near.stopId}:${to.stopId}`));
  assert.ok(f.events.includes(`cycle:${chur.stopId}:${to.stopId}`));
  assert.ok(f.events.includes(`cycle:${rail.stopId}:${to.stopId}`));
  assert.ok(!f.events.includes("nearby"), "Successful initial coverage does not acquire wider neighboring stops");
  assert.ok(selected(result).some(p => metrics(p.journey).bike > 0));
  assert.deepEqual([...new Set(selected(result).flatMap(p => p.categories))].sort(), ["Fastest", "Fewer boardings", "Less effort"]);
  assert.ok(selected(result).every(p => p.journey.transitLegs.every(l => l.mode !== "transit" || bicyclePermission(l) === "confirmed")));
});

it("keeps full acquisition as the default and finds a genuinely better later neighboring-stop journey", async () => {
  const initial = await fixture().run({ acquisitionDepth: "initial" }), f = fixture(), full = await f.run();
  assert.equal(full.acquisitionDepth, "full"); assert.notEqual(full.moreAlternativesAvailable, true);
  assert.ok(f.events.includes(`query:${neighbor.stopId}:${to.stopId}`));
  assert.ok(earliest(full) < earliest(initial), "Initial coverage is not a global optimality assertion");
});

it("retains exact dated permission in early continuation updates and then recovers the wider alternative", async () => {
  const f = fixture(), first = await f.run({ acquisitionDepth: "initial" }), snapshots: { edges: number; confirmed: number }[] = [];
  f.events.length = 0;
  const full = await f.run({ previous: first, acquisitionDepth: "full" }, first.options,
    s => snapshots.push({ edges: s.network.edges.size, confirmed: s.confirmed?.baseline.journeys.length ?? 0 }));
  assert.ok(snapshots[0].edges > 0 && snapshots[0].confirmed > 0, "Continuation must not republish a blank or uncertain graph");
  assert.notEqual(full.network, first.network);
  assert.notEqual(full.moreAlternativesAvailable, true);
  assert.ok(earliest(full) < earliest(first));
});

it("fresh bans remove seeded journeys while preserving the previous session's evidence", async () => {
  const f = fixture(), first = await f.run({ acquisitionDepth: "initial" });
  f.state.permission = "prohibited";
  const snapshots: number[] = [];
  const full = await f.run({ previous: first, acquisitionDepth: "full" }, first.options,
    s => snapshots.push(s.confirmed?.baseline.journeys.filter(j => j.transitLegs.some(l => l.category === "B")).length ?? 0));
  assert.ok(snapshots[0] > 0); assert.ok(snapshots.slice(1).includes(0));
  assert.ok([...full.network.edges.values()].filter(e => e.leg.category === "B").every(e => bicyclePermission(e.leg) === "prohibited"));
  assert.ok(full.baseline.journeys.every(j => j.transitLegs.every(l => l.category !== "B")));
  assert.ok([...first.network.edges.values()].filter(e => e.leg.category === "B").every(e => bicyclePermission(e.leg) === "confirmed"));
});

for (const change of ["date", "origin coordinate", "destination stop", "options"] as const)
  it(`does not inherit initial dated evidence after changing ${change}`, async () => {
    const f = fixture(), first = await f.run({ acquisitionDepth: "initial" }), snapshots: number[] = [];
    await f.run({ previous: first, acquisitionDepth: "full", ...(change === "date" ? { start: new Date(+start + 86400_000) } : {}) },
      change === "options" ? { ...first.options, maxBikeMinutes: 29 } : first.options,
      s => snapshots.push(s.network.edges.size), change === "origin coordinate" ? { ...from, lat: from.lat + .0001 } : from,
      change === "destination stop" ? { ...to, stopId: "changed-stop" } : to);
    assert.equal(snapshots[0], 0, "A fresh query begins without old dated transit evidence");
  });

for (const permission of ["unknown", "prohibited"] as const)
  it(`continues the wider search when initial mixed permission is ${permission}`, async () => {
    const f = fixture(); f.state.permission = permission;
    const result = await f.run({ acquisitionDepth: "initial" });
    assert.notEqual(result.moreAlternativesAvailable, true); assert.ok(f.events.includes("nearby"));
    assert.ok(f.events.includes(`query:${neighbor.stopId}:${to.stopId}`));
    assert.ok([...result.network.edges.values()].filter(e => e.leg.category === "B")
      .every(e => bicyclePermission(e.leg) === (permission === "unknown" ? "uncertain" : "prohibited")));
  });

it("does not pause on a transit-only result or on missing requested effort evidence", async () => {
  for (const scenario of ["no mixed", "missing effort"] as const) {
    const f = fixture();
    if (scenario === "no mixed") f.state.initialFinish = false;
    else { f.state.completeElevation = false; f.state.direct = false; }
    const result = await f.run({ acquisitionDepth: "initial" });
    assert.notEqual(result.moreAlternativesAvailable, true); assert.ok(f.events.includes("nearby"), scenario);
  }
});

it("preserves the unlimited walking allowance when initial results require wider discovery", async () => {
  const f = fixture(); f.state.permission = "prohibited"; f.state.neighborWalking = 70;
  const result = await f.run({ acquisitionDepth: "initial" });
  assert.notEqual(result.moreAlternativesAvailable, true);
  assert.ok(result.confirmed?.baseline.journeys.some(j => j.originStation.id === neighbor.stopId
    && metrics(j).walk === 70 && metrics(j).bike <= 30));
});

it("retains full acquisition for unsupported objectives, hills, and arrival queries", async () => {
  for (const options of [{ ...baseOptions, objectives: ["fewer-reservations" as const] },
    { ...baseOptions, hills: { mode: "gentler" as const, maxUphillPercent: 6, extraMinutes: 15 } },
    { ...baseOptions, arriveBy: time(300) }]) {
    const f = fixture(), result = await f.run({ acquisitionDepth: "initial" }, options);
    assert.notEqual(result.moreAlternativesAvailable, true); assert.ok(f.events.includes("nearby"));
  }
});

it("does not pause a via-point or Extended search", async () => {
  const via = await fixture().run({ acquisitionDepth: "initial", waypoints: [chur] });
  assert.notEqual(via.moreAlternativesAvailable, true);
  assert.deepEqual(via.waypoints, [chur]);
  const extended = await fixture().run({ acquisitionDepth: "initial" },
    { ...baseOptions, maxCyclingTransfers: 0 }, () => {}, from, to, "extended");
  assert.notEqual(extended.moreAlternativesAvailable, true);
  assert.ok(extended.extended);
});

it("rejects an unknown acquisition depth before provider work", async () => {
  const f = fixture();
  await assert.rejects(f.run({ acquisitionDepth: "shortcut" as "initial" }), /initial or full/);
  assert.deepEqual(f.events, []);
});
