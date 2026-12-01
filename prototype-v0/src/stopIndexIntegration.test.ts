import assert from "node:assert/strict";
import { it } from "node:test";
import { findCandidateStations, plan } from "./api.ts";
import { TimetableClient } from "./timetableClient.ts";
import { OfficialStopClient } from "./stopIndexClient.ts";
import { DEFAULT_OPTIONS } from "./model.ts";

const point = { label: "Local test place", lat: 47.15, lon: 8.2 };
const localStops = [{ id: "8500001", name: "Local bus stop", lat: 47.15, lon: 8.2, kind: "bus" },
  { id: "8500002", name: "Local train stop", lat: 47.151, lon: 8.2, kind: "train" }];
const source = { url: "https://data.sbb.ch/", retrievedAt: "2026-11-28T00:00:00Z", dataProcessedAt: "2026-11-28T00:00:00Z", sha256: "a".repeat(64), rawRows: 2, records: 2, excluded: {} };
const liveReply = () => Response.json({ stations: localStops.map(s => ({ id: s.id, name: s.name, icon: s.kind, coordinate: { x: s.lat, y: s.lon } })) });

it("uses reviewed official candidates without live coordinate or expansion probes", async () => {
  const controller = new AbortController(); let live = 0; const indexed: URL[] = [];
  const client = new TimetableClient(controller.signal, 0, async () => { live++; return liveReply(); });
  client.stopDateWindow = { from: "2026-11-28", through: "2026-11-29" };
  client.officialStops = new OfficialStopClient(controller.signal, async input => {
    indexed.push(new URL(String(input), "https://example.test"));
    return Response.json({ coverage: true, stops: localStops, source });
  }, () => Date.parse("2026-11-28T12:00:00Z"));
  const result = await findCandidateStations(point, 60, client, () => {}, true);
  assert.deepEqual(result.map(s => s.id), localStops.map(s => s.id));
  assert.equal(live, 0); assert.equal(client.requests, 0); assert.equal(indexed.length, 1);
  assert.equal(indexed[0].searchParams.get("from"), "2026-11-28");
  assert.equal(indexed[0].searchParams.get("through"), "2026-11-29");
  const fork = client.fork(new AbortController().signal);
  assert.notEqual(fork.officialStops, client.officialStops); assert.deepEqual(fork.stopDateWindow, client.stopDateWindow);
});

for (const failure of ["uncovered", "empty", "down"] as const) it(`retains live discovery after an official index response is ${failure}`, async () => {
  const controller = new AbortController(); let live = 0;
  const client = new TimetableClient(controller.signal, 0, async () => { live++; return liveReply(); });
  client.stopDateWindow = { from: "2026-11-28", through: "2026-11-29" };
  client.failures = 1; client.warnings.add("Earlier provider failure remains visible");
  client.officialStops = new OfficialStopClient(controller.signal, async () => failure === "down"
    ? new Response("Unavailable", { status: 503 }) : Response.json({ coverage: failure !== "uncovered", stops: [], source }));
  const result = await findCandidateStations(point, 5, client, () => {});
  assert.ok(result.some(s => s.id === localStops[0].id)); assert.equal(live, 1); assert.equal(client.requests, 1);
  assert.equal(client.failures, 1); assert.ok(client.warnings.has("Earlier provider failure remains visible"));
});

it("does not clear a live provider cooldown when the local index misses", async () => {
  const controller = new AbortController(); let live = 0;
  const client = new TimetableClient(controller.signal, 0, async () => { live++; return new Response("Busy", { status: 429, headers: { "Retry-After": "60" } }); });
  await client.get("connections", new URLSearchParams({ from: "a" }));
  client.stopDateWindow = { from: "2026-11-28", through: "2026-11-29" };
  client.officialStops = new OfficialStopClient(controller.signal, async () => Response.json({ coverage: false }));
  await findCandidateStations(point, 5, client, () => {});
  assert.equal(live, 1); assert.equal(client.requests, 1); assert.ok(client.failures >= 1);
  assert.ok([...client.warnings].some(warning => warning.includes("busy")));
});

it("sets the complete Swiss service-date window without rounding late departures to the next day", async () => {
  const origin = { ...point, stopId: "8500001" }, destination = { label: "Destination", lat: 47.3, lon: 8.4, stopId: "8500002" };
  for (const arriveBy of [undefined, "2026-11-29T03:00:00Z"]) {
    const session = await plan(origin, destination, "baseline", { ...DEFAULT_OPTIONS, maxAccessMinutes: 0,
      maxEgressMinutes: 0, maxBikeMinutes: 0, arriveBy, horizonMinutes: 120 }, new AbortController().signal, () => {}, () => {},
      { start: new Date("2026-11-28T22:59:30Z"), gapMs: 0, cyclingClient: null, fetcher: async () => Response.json({ stations: [], connections: [] }) });
    assert.deepEqual(session.client.stopDateWindow, { from: "2026-11-28", through: "2026-11-29" });
    assert.equal(session.client.officialStops, undefined, "Injected transports must keep their explicit dependency boundary");
  }
});
