import assert from "node:assert/strict";
import { it } from "node:test";
import { OfficialStopIndex, stopKind, stopSnapshotFresh, type OfficialStopRow, type StopIndexData } from "./stopIndex.ts";
import { selectStations } from "./stationCandidates.ts";
import { bundledStopIndex, handleStopIndex } from "../server/stopIndexHandler.ts";
import { OfficialStopClient } from "./stopIndexClient.ts";
const index = await bundledStopIndex();
const now = new Date(Date.parse(index.data.source.retrievedAt) + 60_000), day = "2026-12-01";
const point = { lat: 47.3769, lon: 8.5417, label: "Zürich" };
const synthetic = (rows: OfficialStopRow[]) => new OfficialStopIndex({ schema: "reroute-official-stop-index-v1",
  source: { url: "https://data.sbb.ch/", retrievedAt: now.toISOString(), dataProcessedAt: now.toISOString(), sha256: "1".repeat(64), rawRows: rows.length, records: rows.length, excluded: {} },
  reviewedThrough: "2026-12-28", records: rows } satisfies StopIndexData);

it("retains exact official identities, border service points and the raw source denominator", () => {
  assert.equal(index.data.source.rawRows, 54948);
  assert.equal(index.data.source.records, 54941);
  assert.equal(index.data.records.filter(r => r[8] === "CH").length, 27088);
  for (const id of ["8505581", "8505594", "8505578"]) {
    const row = index.resolve(id); assert.ok(row, `Retained border point ${id}`); assert.equal(row[8], "IT");
    assert.equal(index.resolve(row[1]), row);
  }
  assert.equal(index.resolve("ch:1:sloid:5581:1:1"), undefined, "No invented platform alias");
  assert.equal(index.resolve("S. Maria Maggiore"), undefined, "Names are not identity joins");
});

it("matches brute-force candidate selection across urban, rural, Alpine and border positions", () => {
  for (const [lat, lon] of [[47.3769, 8.5417], [46.2044, 6.1432], [46.2333, 8.5367], [46.4929, 9.8398], [47.554, 7.59], [46.8, 7.1], [47.1, 9.5], [46, 8]]) {
    const p = { lat, lon, label: "Test point" };
    for (const minutes of [0, 8, 40, 120]) {
      const all = index.data.records.filter(r => r[6] <= day && r[7] >= day)
        .map(r => ({ id: r[0], name: r[2], lat: r[3], lon: r[4], kind: stopKind(r[5]) }));
      const expected = selectStations(all, p, minutes, 32).map(s => s.id);
      assert.deepEqual(index.nearby(p, minutes, day).map(s => s.id), expected);
    }
  }
});

it("respects validity by requested date and preserves distinct nearby stops", () => {
  const make = (id: string, from: string, through: string): OfficialStopRow => [id, `ch:1:sloid:${id}`, "Same displayed name", 47, 8, ["BUS"], from, through, "CH"];
  const data = synthetic([make("8500001", "2026-01-01", "2026-12-01"), make("8500002", "2026-12-02", "9999-12-31")]);
  const p = { lat: 47, lon: 8, label: "Same location" };
  assert.deepEqual(data.nearby(p, 0, "2026-12-01").map(s => s.id), ["8500001"]);
  assert.deepEqual(data.nearby(p, 0, "2026-12-02").map(s => s.id), ["8500002"]);
  assert.equal(data.nearby(p, 0, "2026-12-01", "2026-12-02").length, 2);
});

it("refuses stale, historical, future-unreviewed and out-of-pilot lookups without fabricating coverage", () => {
  assert.equal(index.covers(point, day, day, now), true);
  assert.equal(index.covers(point, "2026-11-27", day, now), false);
  const beyondReview = new Date(Date.parse(index.data.reviewedThrough) + 86400_000).toISOString().slice(0, 10);
  assert.equal(index.covers(point, day, beyondReview, now), false);
  assert.equal(index.covers(point, day, day, new Date("2026-12-29T00:00:00Z")), false);
  assert.equal(index.covers({ ...point, lat: 51 }, day, day, now), false);
});

it("removes conflicting aliases without merging service points or inferring hierarchy", () => {
  const a: OfficialStopRow = ["8500001", "ch:1:sloid:shared", "A", 47, 8, ["TRAIN"], "2026-01-01", "9999-12-31", "CH"];
  const b: OfficialStopRow = ["8500002", a[1], "B", 47, 8, ["BUS"], a[6], a[7], "CH"];
  const data = synthetic([a, b]);
  assert.equal(data.resolve(a[1]), undefined); assert.equal(data.resolve(a[0]), a); assert.equal(data.resolve(b[0]), b);
  assert.throws(() => synthetic([a, a]), /Invalid official service point/);
});

it("serves bounded metadata and falls back without charging an upstream timetable request", async () => {
  const query = new URLSearchParams({ lat: String(point.lat), lon: String(point.lon), minutes: "120", from: day });
  const response = await handleStopIndex(new Request("https://example.test/api/stops/v1?" + query), async () => index, now);
  const body = await response.json();
  assert.equal(body.coverage, true); assert.ok(body.stops.length <= 32); assert.equal(body.identities.length, body.stops.length);
  assert.match(body.meaning, /no platform.*bicycle-carriage permission/);
  query.set("from", "2027-01-01");
  assert.equal((await (await handleStopIndex(new Request("https://example.test/api/stops/v1?" + query), async () => index, now)).json()).coverage, false);
  assert.equal((await handleStopIndex(new Request("https://example.test/api/stops/v1?lat=NaN"), async () => index, now)).status, 400);
  const client = new OfficialStopClient(new AbortController().signal, async input => handleStopIndex(new Request("https://example.test" + input), async () => index, now), () => +now);
  assert.ok((await client.nearby(point, 20, day))?.length);
  assert.equal(await client.nearby(point, 20, "2027-01-01"), null);
  const down = new OfficialStopClient(new AbortController().signal, async () => new Response("Unavailable", { status: 503 }));
  assert.equal(await down.nearby(point, 20, day), null);
});

it("separates daily edition freshness from future service dates and rejects unverifiable source clocks", () => {
  const source = index.data.source, expiry = Date.parse(source.dataProcessedAt!) + 24 * 60 * 60_000;
  assert.equal(stopSnapshotFresh(source, expiry - 1), true);
  assert.equal(stopSnapshotFresh(source, expiry), false, "A fresh download cannot prolong an old publisher edition");
  assert.equal(index.covers(point, day, day, new Date(expiry)), false);
  assert.equal(stopSnapshotFresh({ ...source, dataProcessedAt: undefined }, +now), false);
  assert.equal(stopSnapshotFresh({ ...source, dataProcessedAt: "invalid" }, +now), false);
  assert.equal(stopSnapshotFresh(source, Date.parse(source.retrievedAt) - 1), false);
  assert.equal(stopSnapshotFresh({ ...source, dataProcessedAt: new Date(+now + 1).toISOString() }, +now), false);
  assert.equal(stopSnapshotFresh({ ...source, retrievedAt: "2026-11-27T01:00:00Z" }, +now), false);
});

it("expires cached client candidates and bounds HTTP caching before the edition boundary", async () => {
  const expiry = Date.parse(index.data.source.dataProcessedAt!) + 24 * 60 * 60_000;
  let clock = expiry - 1_000, requests = 0;
  const url = "https://example.test/api/stops/v1?" + new URLSearchParams({ lat: String(point.lat), lon: String(point.lon), minutes: "20", from: day });
  const response = await handleStopIndex(new Request(url), async () => index, new Date(clock));
  assert.equal(response.headers.get("Cache-Control"), "private, max-age=1");
  const client = new OfficialStopClient(new AbortController().signal, async () => {
    requests++; return handleStopIndex(new Request(url), async () => index, new Date(clock));
  }, () => clock);
  assert.ok((await client.nearby(point, 20, day))?.length);
  clock = expiry;
  assert.equal(await client.nearby(point, 20, day), null);
  assert.equal(requests, 1);
  assert.equal((await (await handleStopIndex(new Request(url), async () => index, new Date(clock))).json()).coverage, false);
});
