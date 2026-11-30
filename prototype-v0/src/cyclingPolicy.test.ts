import assert from "node:assert/strict";
import { it } from "node:test";
import { CyclingClient } from "./cyclingClient.ts";
import { cyclingKey } from "./cycling.ts";
import { DEFAULT_HILLS } from "./hills.ts";
import { DEFAULT_OPTIONS, categorize, cyclingChoices, emptyNetwork, solve } from "./model.ts";
import { signedCyclingStretch } from "./signedCycling.ts";
import type { Place, TransitLeg } from "./routing.ts";

const origin: Place = { label: "Home", lat: 46.72, lon: 8.12 };
const boarding = { id: "A", name: "A", lat: 46.73, lon: 8.12 };
const destination: Place = { label: "Destination", stopId: "D", lat: 46.8, lon: 8.12 };
const start = new Date("2026-11-19T09:00:00Z");
const at = (m: number) => new Date(+start + m * 60_000);
function response(road: boolean) {
  return { features: [{ geometry: { type: "LineString", coordinates: road
    ? [[8.12, 46.72, 400], [8.1201, 46.725, 400], [8.12, 46.73, 400]]
    : [[8.12, 46.72, 400], [8.12, 46.73, 400]] }, properties: {
    "track-length": road ? 1113 : 1112, "total-time": road ? 500 : 600,
    voicehints: road ? [[1, 2]] : [],
    messages: [["Longitude", "Latitude", "WayTags"], [8120000, 46730000,
      "highway=cycleway surface=asphalt bicycle=yes" + (road ? "" : " route_bicycle_rcn=yes")]],
  } }] };
}

for (const [preference, followSigned] of [["fastest", true], ["simplest", false]] as const) {
  it(`preserves ${followSigned ? "Follow signed routes" : "Fewest turns"} in complete journey ranking while retaining raw acquisition bounds`, async () => {
    let calls = 0;
    const client = new CyclingClient(new AbortController().signal, async input => {
      calls++; return Response.json(response(new URL(String(input)).searchParams.get("profile") === "fastbike"));
    }, 0, false, null, undefined, preference, null, DEFAULT_HILLS, false, false, followSigned);
    const chosen = await client.route(origin, boarding);
    assert.ok(chosen); assert.equal(chosen.minutes, 10);
    const key = cyclingKey(origin, boarding);
    assert.deepEqual(client.candidateRoutes.get(key)!.map(route => route.minutes), [10, 9]);
    assert.deepEqual(client.acquisitionCandidates.get(key)!.map(route => route.minutes).sort((a, b) => a - b), [9, 10]);
    assert.equal(calls, 2);
    const network = emptyNetwork();
    network.stops.set("A", boarding); network.stops.set("D", { ...destination, id: "D", name: "D" });
    network.cycling = client.routes; network.cyclingVariants = client.candidateRoutes;
    const leg: TransitLeg = { mode: "transit", from: "A", to: "D", fromId: "A", toId: "D", fromPoint: boarding,
      toPoint: destination, departure: at(20), arrival: at(40), departurePlatform: null, arrivalPlatform: null,
      service: "Train", serviceName: null, direction: null };
    network.edges.set("train", { id: "train", from: "A", to: "D", leg });
    const options = { ...DEFAULT_OPTIONS, objectives: ["fastest", "less-effort"] as const,
      cyclingRoutePreference: preference, followSignedRoutes: followSigned };
    const cards = categorize(solve(network, origin, destination, start, options, "baseline").journeys, options);
    assert.ok(cards.length);
    assert.equal(cards.find(card => card.categories.includes("Fastest"))!.journey.originStation.cyclingRoute?.minutes, 9);
    const preferred = cards.find(card => card.categories.includes("Preferred cycling"))!;
    assert.ok(preferred, "The requested cycling preference must survive beside the unchanged fastest reference");
    assert.equal(preferred.journey.originStation.cyclingRoute?.minutes, 10);
    assert.equal(preferred.journey.originStation.cyclingRoute?.preferenceNote, chosen.preferenceNote);
    if (followSigned) assert.ok(signedCyclingStretch(preferred.journey.originStation.cyclingRoute!).longestM > 1000);
    else assert.equal(preferred.journey.originStation.cyclingRoute?.turnCount, 0);
    assert.equal(Math.min(...cyclingChoices({ ...network, cyclingVariants: client.acquisitionCandidates }, origin, boarding).map(link => link.minutes)), 9);
    const fork = client.fork(new AbortController().signal);
    assert.deepEqual(fork.candidateRoutes.get(key)!.map(route => route.minutes), [10, 9]);
    assert.equal(fork.acquisitionCandidates.get(key)!.length, 2);
    assert.equal((await fork.route(origin, boarding))!.minutes, 10);
    assert.equal(calls, 2, "Retaining both pools and forking must not add provider requests");
  });
}

it("retains an eight-minute quiet path beside a five-minute road when the complete journey fits the original allowance", async () => {
  const client = new CyclingClient(new AbortController().signal, async input => {
    const road = new URL(String(input)).searchParams.get("profile") === "fastbike";
    const data = response(road);
    data.features[0].properties["total-time"] = road ? 300 : 480;
    data.features[0].properties.messages[1][2] = road
      ? "highway=residential maxspeed=50 surface=asphalt" : "highway=cycleway surface=asphalt bicycle=yes";
    return Response.json(data);
  }, 0, false, null, undefined, "fastest", null, DEFAULT_HILLS, true);
  const ordinary = await client.route(origin, boarding);
  assert.equal(ordinary!.minutes, 5);
  assert.equal(client.trafficRoutes.get(cyclingKey(origin, boarding))!.minutes, 8);
  const network = emptyNetwork();
  network.stops.set("A", boarding); network.stops.set("D", { ...destination, id: "D", name: "D" });
  network.cycling = client.routes; network.cyclingVariants = client.candidateRoutes;
  const leg: TransitLeg = { mode: "transit", from: "A", to: "D", fromId: "A", toId: "D", fromPoint: boarding,
    toPoint: destination, departure: at(12), arrival: at(60), departurePlatform: null, arrivalPlatform: null,
    service: "Train", serviceName: null, direction: null };
  network.edges.set("train", { id: "train", from: "A", to: "D", leg });
  const options = { ...DEFAULT_OPTIONS, objectives: ["fastest", "less-traffic"] as const, cyclingRoutePreference: "fastest" as const };
  const result = solve(network, origin, destination, start, options, "baseline");
  const cards = categorize(result.journeys, options);
  assert.equal(cards.find(card => card.categories.includes("Fastest"))!.journey.originStation.cyclingRoute!.minutes, 5);
  assert.equal(cards.find(card => card.categories.includes("Relaxed cycling"))!.journey.originStation.cyclingRoute!.minutes, 8);
  assert.equal(client.requests, 2, "Global comparison reuses the same bounded checked paths");
});
