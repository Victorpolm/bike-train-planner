import assert from "node:assert/strict";
import { it } from "node:test";
import { readFileSync } from "node:fs";
import fixture from "./fixtures/reported-reservation-defaults-2026-11-11.json" with { type: "json" };
import { resolveStopIdentities, stopIdentityIndex } from "../server/stopIdentity.ts";
import { createOjpHandler } from "../server/ojpHandler.ts";
import { addOjpConnections, applyBicycleEvidence, OjpClient } from "./ojpClient.ts";
import { emptyNetwork, DEFAULT_OPTIONS } from "./model.ts";
import { plan } from "./api.ts";
import { carriageForLeg, interpretBicycleAttributes, withTripInfoRule } from "./bicycleCarriage.ts";
import { bicycleStatus } from "./bicycleStatus.ts";
import { bicycleLegAllowed } from "./bicyclePermission.ts";
import { StationTransferClient } from "./stationTransferClient.ts";
import { swissStopId } from "./transitScope.ts";
import { applyRealtimeService } from "./realtimeService.ts";
import type { OjpConnections } from "./ojp.ts";
import type { TransferData } from "../server/transferFeeds.ts";

async function captured() {
  const data = structuredClone(fixture) as OjpConnections;
  for (const leg of data.legs) if (leg.reference)
    leg.stopIdentities = await resolveStopIdentities(leg.reference.fromRef, leg.reference.toRef);
  return data;
}

it("resolves the reported IC and bus legs before platform lookup and preserves the ICE requirement and GPX ban", async () => {
  const n = emptyNetwork(); addOjpConnections(n, await captured());
  const expected = new Set(["IC61", "IC6", "B 60", "B 108", "S60", "B 424"]);
  for (const { leg } of n.edges.values()) {
    const rule = carriageForLeg(leg);
    if (expected.has(leg.service)) {
      assert.equal(rule.bikeReservation, "not-required", leg.service);
      assert.equal(rule.permission, "confirmed", leg.service);
      assert.ok(swissStopId(leg, "arrival")); assert.ok(swissStopId(leg, "departure"));
    } else if (leg.service === "ICE") assert.equal(rule.bikeReservation, "required");
    else assert.equal(rule.permission, "prohibited");
  }
  await new StationTransferClient(async () => new Response("Unavailable", { status: 503 })).hydrate(n, new AbortController().signal);
  for (const { leg } of n.edges.values()) if (expected.has(leg.service)) {
    assert.equal(leg.stationArrival?.status, "unavailable");
    assert.equal(carriageForLeg(leg).bikeReservation, "not-required", leg.service);
    leg.realtime = { checkedAt: fixture.checked, departurePlatform: "999", arrivalPlatform: "changed" };
    assert.equal(carriageForLeg(leg).bikeReservation, "not-required", "Platform changes cannot erase stop identity");
  }
});

it("uses the real planner acquisition path with a failed transfer endpoint", async () => {
  const data = await captured(); data.legs = data.legs.filter(l => l.service === "IC6");
  const leg = data.legs[0], signal = new AbortController().signal;
  const from = { ...leg.from, label: leg.from.name, stopId: "8507000" }, to = { ...leg.to, label: leg.to.name, stopId: "8507483" };
  const s = await plan(from, to, "baseline", { ...DEFAULT_OPTIONS, maxAccessMinutes: 0, maxEgressMinutes: 0, maxBikeMinutes: 0 }, signal, () => {}, () => {}, {
    start: new Date(Date.parse(leg.departure) - 10 * 60_000), gapMs: 0, cyclingClient: null,
    fetcher: async () => Response.json({ stations: [], connections: [] }),
    stationTransferFetcher: async () => new Response("Unavailable", { status: 503 }),
    ojpClient: new OjpClient(signal, async () => Response.json(data)),
  });
  assert.ok(s.baseline.journeys.length);
  const displayed = s.baseline.journeys.flatMap(j => j.transitLegs).find(l => l.service === "IC6")!;
  assert.match(bicycleStatus(displayed).title, /Bikes allowed.*No reservation required/);
});

it("delivers stop identity from the actual OJP HTTP handler", async () => {
  const xml = readFileSync(new URL("./fixtures/ojp-2026-09-24/rail-off.xml", import.meta.url), "utf8");
  const handler = createOjpHandler(async () => new Response(xml), 0, 30_000, async () => {});
  const response = await handler(new Request("https://app.test/api/ojp/connections", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ from: { id: "8503000", name: "Zürich HB", lat: 47.378, lon: 8.54 },
      to: { id: "8507000", name: "Bern", lat: 46.949, lon: 7.439 }, departure: "2026-09-24T08:00:00Z" }) }), { OJP_API_KEY: "test-key" });
  assert.equal(response.status, 200);
  const data = await response.json() as OjpConnections;
  assert.ok(data.legs.some(l => l.stopIdentities?.departure?.stationId && l.stopIdentities.arrival?.stationId));
});

it("recovers identity through exact-service refresh and rejects changed references and contradictory graph nodes", async () => {
  const raw = structuredClone(fixture) as OjpConnections, n = emptyNetwork(); addOjpConnections(n, raw);
  const leg = [...n.edges.values()].find(e => e.leg.service === "B 108")!.leg;
  assert.equal(swissStopId(leg, "departure"), null);
  const updated = applyRealtimeService(leg, { checked: fixture.checked, rule: interpretBicycleAttributes([]),
    stopIdentities: await resolveStopIdentities(leg.ojp!.fromRef, leg.ojp!.toRef) });
  applyBicycleEvidence(n, updated, updated.bicycleEvidence!);
  const refreshed = [...n.edges.values()].find(e => e.leg.service === "B 108")!.leg;
  assert.equal(carriageForLeg(refreshed).bikeReservation, "not-required");
  refreshed.ojp!.fromRef = "ch:1:sloid:unmatched";
  assert.equal(swissStopId(refreshed, "departure"), null);
  refreshed.ojp!.fromRef = updated.stopIdentities!.departure!.ref;
  refreshed.fromId = "8000001";
  assert.equal(swissStopId(refreshed, "departure"), null);
  const index = stopIdentityIndex({ feed: { source: "official", version: "test" }, stops: [
    ["a", "ambiguous", "8503000", -1, "", "1"], ["b", "ambiguous", "8000001", -1, "", "1"],
  ], rules: [] } as unknown as TransferData);
  assert.equal(index("ambiguous"), undefined, "Foreign and Swiss alias conflicts must not select the Swiss match");
});

it("keeps unknown bus acceptance separate from a no-reservation default, including generic special conditions", async () => {
  const data = await captured(), n = emptyNetwork(); addOjpConnections(n, data);
  const bus = [...n.edges.values()].find(e => e.leg.service === "B 424")!.leg;
  bus.bicycleEvidence!.permission = "unknown";
  const attr = (text: string) => ({ code: "I", text, scope: "service" as const });
  for (const text of ["Bicycles subject to special conditions", "Bicycles: space limited, wheelchairs have priority", "Bicycles: please load independently"]) {
    const l = { ...bus, bicycleEvidence: withTripInfoRule(bus.bicycleEvidence!, interpretBicycleAttributes([attr(text)]), fixture.checked) };
    assert.equal(carriageForLeg(l).permission, "uncertain"); assert.equal(carriageForLeg(l).bikeReservation, "not-required");
    assert.equal(bicycleLegAllowed(l, "include-unknown", "confirmed"), false);
    assert.equal(bicycleStatus(l).title, "Bicycle carriage not verified for this bus");
    assert.match(bicycleStatus(l).carriageNotice!, /If bicycle carriage is permitted: no reservation required/);
  }
  const booking = { ...bus, bicycleEvidence: withTripInfoRule(bus.bicycleEvidence!, interpretBicycleAttributes([attr("Bicycles: advance booking on selected departures")]), fixture.checked) };
  assert.equal(carriageForLeg(booking).bikeReservation, "unknown");
  const ban = { ...bus, bicycleEvidence: withTripInfoRule(bus.bicycleEvidence!, interpretBicycleAttributes([{ code: "A__VN", text: "", scope: "service" }]), fixture.checked) };
  assert.equal(bicycleStatus(ban).reservationApplicability, "not-applicable");
  assert.equal(bicycleLegAllowed(ban, "include-unknown", "allow-uncertain"), false);
});

it("applies the IC calendar and preserves FLP weekday occupancy bans on date variants", async () => {
  const n = emptyNetwork(); addOjpConnections(n, await captured());
  for (const { leg } of n.edges.values()) if (["IC6", "IC61", "S60"].includes(leg.service)) {
    for (const [day, time, expected] of leg.service === "S60"
      ? [["2026-11-11", "00:09", "confirmed"], ["2026-11-12", "00:09", "confirmed"], ["2026-11-12", "07:09", "prohibited"]]
      : [["2026-11-11", "16:34", "not-required"], ["2026-08-07", "16:34", "required"]]) {
      const copy = structuredClone(leg), departure = new Date(`${day}T${time}:00+01:00`);
      copy.arrival = new Date(+departure + 20 * 60_000); copy.departure = departure;
      copy.bicycleEvidence!.departure = departure.toISOString();
      assert.equal(leg.service === "S60" ? carriageForLeg(copy).permission : carriageForLeg(copy).bikeReservation, expected);
    }
  }
});
