import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { CyclingClient } from "./cyclingClient.ts";
import { cyclingKey } from "./cycling.ts";
import { haversineKm } from "./routing.ts";

const recorded = JSON.parse(readFileSync(new URL("./fixtures/zurich-laax-cycling-failure-2026-11-11.json", import.meta.url), "utf8"));
const { from, to } = recorded;
const interrupted = () => new Response(recorded.response.body, { status: recorded.response.status });
// Synthetic success geometry isolates recovery; it is not a captured Zürich–Laax path.
const coordinates = [[from.lon, from.lat], [to.lon, to.lat]];
const distance = haversineKm(from, to) * 1000;
const primaryRoute = () => Response.json({ features: [{ geometry: { type: "LineString", coordinates },
  properties: { "track-length": distance, "total-time": 36000 } }] });
const backupRoute = (mode: string) => Response.json({ code: "Ok", routes: [{ distance, duration: 36000,
  geometry: { type: "LineString", coordinates }, legs: [{ steps: [{ mode }] }] }] });

it("recovers the recorded Zürich–Laax watchdog interruption through the checked cycling backup", async () => {
  let primary = 0, backup = 0;
  const client = new CyclingClient(new AbortController().signal, async () => { primary++; return interrupted(); }, 0, false,
    async () => { backup++; return backupRoute("cycling"); });
  const route = await client.route(from, to);
  assert.equal(route?.source, "OSRM");
  assert.equal(primary, 1); assert.equal(backup, 1);
  assert.equal(client.failedLinks.size, 0); assert.equal(client.warnings.size, 0);
});

it("retries BRouter after the recorded interruption when the backup includes a ferry", async () => {
  let primary = 0, backup = 0;
  const client = new CyclingClient(new AbortController().signal, async () => ++primary === 1 ? interrupted() : primaryRoute(), 0, false,
    async () => { backup++; return backupRoute("ferry"); });
  const route = await client.route(from, to);
  assert.equal(route?.source, "BRouter");
  assert.equal(primary, 2); assert.equal(backup, 1); assert.equal(client.requests, 3);
  assert.equal(client.failedLinks.size, 0);
});

it("uses the existing road profile for the bounded retry when the primary is interrupted and the backup is unusable", async () => {
  const requests: URL[] = [];
  const client = new CyclingClient(new AbortController().signal, async input => {
    const url = new URL(String(input)); requests.push(url);
    return url.searchParams.get("profile") === "fastbike" ? primaryRoute() : interrupted();
  }, 0, false, async () => backupRoute("ferry"), undefined, "simplest", null);
  const route = await client.route(from, to);
  assert.ok(route); assert.equal(requests.length, 2); assert.equal(client.requests, 3);
  assert.equal(requests[0].searchParams.get("profile"), "trekking");
  assert.equal(requests[1].searchParams.get("profile"), "fastbike");
  for (const flag of ["allow_steps", "allow_motorways", "allow_ferries"])
    assert.equal(requests[1].searchParams.get("profile:" + flag), "0");
  assert.equal(requests[1].searchParams.get("profile:considerTurnRestrictions"), "1");
  assert.match(route.preferenceNote!, /Recovered cycling path.*comparison.*incomplete/);
});

it("bounds repeated watchdog failures without caching them as a permanent missing path", async () => {
  let calls = 0;
  const client = new CyclingClient(new AbortController().signal, async () => ++calls <= 2 ? interrupted() : primaryRoute(), 0, false);
  assert.equal(await client.route(from, to), null);
  assert.equal(calls, 2);
  assert.equal(client.routes.has(cyclingKey(from, to)), false);
  assert.match(client.failedLinks.get(cyclingKey(from, to))!.message, /interrupted|busy/i);
  assert.ok(await client.route(from, to));
  assert.equal(calls, 3); assert.equal(client.failedLinks.size, 0); assert.equal(client.warnings.size, 0);
});

it("retains the rejected backup mode instead of reporting only the primary interruption", async () => {
  const client = new CyclingClient(new AbortController().signal, async () => interrupted(), 0, false,
    async () => backupRoute("pushing bike"));
  assert.equal(await client.route(from, to), null);
  const failure = client.failedLinks.get(cyclingKey(from, to))!;
  assert.match(failure.message, /Backup:.*Pushing-bike labels/);
  assert.equal(failure.fallbackEvidence?.steps[0].movement, "unverified-pushing");
  assert.equal(failure.fallbackEvidence?.steps[0].providerMode, "pushing bike");
  assert.equal(client.routes.has(cyclingKey(from, to)), false);
});
