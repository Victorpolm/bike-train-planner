import assert from "node:assert/strict";
import { it } from "node:test";
import { connectCyclingEndpoints } from "./endpointWalking.ts";
import { cyclingEffort, cyclingFits, cyclingTravelPoints, EndpointSnapError, parseCyclingRoute } from "./cycling.ts";
import { CyclingClient } from "./cyclingClient.ts";
import { haversineKm, type Point } from "./routing.ts";
import { navigationTrip, type NavigationInput } from "./navigation.ts";
import { DEFAULT_OPTIONS } from "./model.ts";
import { emptyJourneyLibrary, saveJourney, encodeJourneyLibrary, parseJourneyLibrary, validateSavedTrip } from "./savedJourneys.ts";

const a = { lat: 47, lon: 8 }, b = { lat: 47.02, lon: 8 };
const from = { ...a, lat: a.lat - .004 }, to = { ...b, lat: b.lat + .004 };
function geometry(x: Point, y: Point) {
  return { features: [{ geometry: { type: "LineString", coordinates: [[x.lon, x.lat], [y.lon, y.lat]] },
    properties: { "track-length": haversineKm(x, y) * 1000, "total-time": 600 } }] };
}
function foot(x: Point, y: Point, mode = "walking", duration = 480) {
  const middle = { lat: (x.lat + y.lat) / 2, lon: x.lon + .001 };
  const distance = (haversineKm(x, middle) + haversineKm(middle, y)) * 1000;
  return { code: "Ok", routes: [{ distance, duration, geometry: { type: "LineString", coordinates: [[x.lon, x.lat], [middle.lon, middle.lat], [y.lon, y.lat]] },
    legs: [{ steps: [{ mode }] }] }] };
}
it("extends both endpoints through directional walking paths and counts their time exactly once", async () => {
  const calls: Point[][] = [];
  const route = await connectCyclingEndpoints(geometry(a, b), from, to, undefined, async (x, y) => { calls.push([x, y]); return foot(x, y); });
  assert.equal(calls.length, 2); assert.deepEqual(calls[0], [from, a]); assert.deepEqual(calls[1], [b, to]);
  assert.equal(route.connectorMinutes, 16); assert.equal(route.minutes, 26);
  assert.equal(cyclingEffort(route).bike, 10); assert.equal(cyclingEffort(route).walk, 16);
  assert.equal(cyclingFits(route, 10, 16), true); assert.equal(cyclingFits(route, 10, 15), false);
  assert.equal(route.distanceKm, haversineKm(a, b), "Keep cycling attributes separate from walking approaches");
  assert.equal(cyclingTravelPoints(route).length, 8);
  assert.ok(cyclingTravelPoints(route).some(p => p.lon === 8.001), "Retain actual curved walking geometry");
  assert.throws(() => parseCyclingRoute(geometry(a, b), from, to), EndpointSnapError, "Ordinary snap validation stays strict");
});
it("requires a mapped approach for a 111 m gap and preserves only a tiny coordinate tolerance", async () => {
  const origin = { ...a, lat: a.lat - .001 };
  const route = await connectCyclingEndpoints(geometry(a, b), origin, b, undefined, async (x, y) => foot(x, y));
  assert.equal(route.endpointWalking?.start?.from, origin); assert.equal(route.connectorMinutes, 8);
  const close = await connectCyclingEndpoints(geometry(a, b), { ...a, lat: a.lat - .0001 }, b, undefined, async () => { throw new Error("Unexpected call"); });
  assert.equal(close.endpointWalking, undefined); assert.ok(close.connectorMinutes > 0 && close.connectorMinutes < .2);
  await assert.rejects(connectCyclingEndpoints(geometry(a, b), origin, b, undefined, async () => ({ code: "NoRoute" })), /No mapped walking approach/);
});
it("rejects distant anchors, missing pedestrian paths, hidden transport and excessive walking detours", async () => {
  await assert.rejects(connectCyclingEndpoints(geometry(a, b), { ...a, lat: a.lat - .01 }, to, undefined, async () => { throw new Error("Should not call"); }), EndpointSnapError);
  for (const mode of ["ferry", "cycling", "driving"]) {
    await assert.rejects(connectCyclingEndpoints(geometry(a, b), from, b, undefined, async (x, y) => foot(x, y, mode)), /No mapped walking approach/);
  }
  await assert.rejects(connectCyclingEndpoints(geometry(a, b), from, b, undefined, async (x, y) => foot(x, y, "walking", 3601)), EndpointSnapError);
  await assert.rejects(connectCyclingEndpoints(geometry(a, b), from, b, undefined, async () => foot(a, b)), EndpointSnapError);
  await assert.rejects(connectCyclingEndpoints(geometry(a, b), from, b, undefined,
    async (x, y) => foot({ ...x, lat: x.lat + .001 }, y)), EndpointSnapError, "A long approach needs closely matched pedestrian endpoints");
  await assert.rejects(connectCyclingEndpoints(geometry(a, b), from, b, undefined,
    async (x, y) => foot({ ...x, lat: x.lat + .00025 }, y)), EndpointSnapError, "A 28 m unresolved entrance is not a checked approach");
  await assert.rejects(connectCyclingEndpoints(geometry(a, b), from, b, undefined,
    async (x, y) => foot(y, x)), EndpointSnapError, "A path in the opposite direction cannot establish access");
});
it("tries the existing second bicycle profile when the first anchor has no mapped approach", async () => {
  const origin = { ...a, lat: a.lat - .001 }, reachable = { lat: a.lat - .0005, lon: a.lon - .001 };
  const profiles: string[] = [], walks: string[] = [];
  const client = new CyclingClient(new AbortController().signal, async input => {
    const profile = new URL(String(input)).searchParams.get("profile")!; profiles.push(profile);
    return Response.json(geometry(profile === "fastbike" ? reachable : a, b));
  }, 0, false, async input => {
    walks.push(String(input));
    return String(input).includes(`${reachable.lon},${reachable.lat}`) ? Response.json(foot(origin, reachable)) : Response.json({ code: "NoRoute" });
  });
  const route = await client.route(origin, b);
  assert.ok(route); assert.equal(profiles.length, 2); assert.equal(profiles[1], "fastbike");
  assert.equal(walks.length, 2); assert.equal(client.requests, 4);
  assert.equal(route.from, origin); assert.equal(route.points[0].lon, reachable.lon);
  assert.equal(route.endpointWalking?.start?.to.lon, reachable.lon);
});
it("does not reuse an inaccessible anchor as a straight connector and caches its foot reply", async () => {
  let cycleCalls = 0, footCalls = 0, nearestCalls = 0;
  const origin = { ...a, lat: a.lat - .001 };
  const client = new CyclingClient(new AbortController().signal, async () => { cycleCalls++; return Response.json(geometry(a, b)); },
    0, false, async input => {
      if (String(input).includes("/nearest/")) { nearestCalls++; return Response.json({ code: "NoSegment" }); }
      footCalls++; return Response.json({ code: "NoRoute" });
    });
  assert.equal(await client.route(origin, b), null);
  assert.equal(cycleCalls, 2); assert.equal(footCalls, 1); assert.equal(nearestCalls, 1); assert.equal(client.requests, 4);
  assert.ok(client.failureKinds.has("off-network"));
  assert.match([...client.warnings].join(" "), /mapped walking approach.*entrance/);
});
it("rejects backup cycling snaps whose pedestrian connection cannot be checked", async () => {
  const origin = { ...a, lat: a.lat - .001 };
  const client = new CyclingClient(new AbortController().signal, async () => new Response("operation killed by timeout", { status: 400 }),
    0, false, async input => String(input).includes("routed-foot") ? Response.json({ code: "NoRoute" }) : Response.json(foot(a, b, "cycling", 600)));
  assert.equal(await client.route(origin, b), null);
  assert.equal(client.routes.get(`${origin.lat.toFixed(6)},${origin.lon.toFixed(6)}>${b.lat.toFixed(6)},${b.lon.toFixed(6)}`), undefined);
});
it("counts walking approaches against the shared request cap and never fills an unchecked gap", async () => {
  let footCalls = 0;
  const origin = { ...a, lat: a.lat - .001 };
  const client = new CyclingClient(new AbortController().signal, async () => Response.json(geometry(a, b)),
    0, false, async (input) => { footCalls++; return Response.json(foot(origin, a)); });
  client.requests = 31;
  assert.equal(await client.route(origin, b), null);
  assert.equal(client.requests, 32); assert.equal(footCalls, 0);
  assert.ok(client.failureKinds.has("limit"));
  assert.match([...client.warnings].join(" "), /Walking approach search limit/);
});
it("widens a missing-endpoint search once, preserves original pins and caches the completed approach", async () => {
  const radii: string[] = [], signal = new AbortController().signal;
  const client = new CyclingClient(signal, async input => {
    const url = new URL(String(input)); radii.push(url.searchParams.get("profile:waypointCatchingRange")!);
    assert.equal(url.searchParams.get("profile:use_dynamic_range"), "0");
    assert.equal(url.searchParams.get("profile:add_beeline"), "0");
    return radii.length === 1 ? new Response("from-position not mapped", { status: 400 }) : Response.json(geometry(a, b));
  }, 0, false, async input => { assert.match(String(input), /routed-foot/); return Response.json(foot(from, a)); }, undefined, "fastest", null);
  const route = await client.route(from, b); assert.ok(route);
  assert.deepEqual(radii, ["250", "1000"]); assert.equal(client.requests, 3); assert.equal(client.failedLinks.size, 0);
  assert.equal(route.from, from); assert.equal(route.to, b); assert.equal(route.endpointWalking?.start?.minutes, 8);
  assert.equal(route.alternativesChecked, 1); assert.match(route.preferenceNote!, /not compared/);
  assert.equal(await client.route(from, b), route); assert.equal(client.requests, 3);
});
it("does not turn a disconnected route into an unchecked pedestrian workaround", async () => {
  let calls = 0;
  const client = new CyclingClient(new AbortController().signal, async () => { calls++; return new Response("no track found", { status: 400 }); },
    0, false, async input => { assert.match(String(input), /\/nearest\//); return Response.json({ code: "NoSegment" }); });
  assert.equal(await client.route(from, b), null); assert.equal(calls, 1); assert.ok(client.failureKinds.has("no-route"));
});
it("retains approach geometry and times through saving and navigation, and rejects corrupt approach data", async () => {
  const route = await connectCyclingEndpoints(geometry(a, b), from, to, undefined, async (x, y) => foot(x, y));
  const start = new Date("2026-11-11T08:00:00Z");
  const input: NavigationInput = { key: "walking-approach", journey: null, cycling: { routes: [route], minutes: route.minutes,
    distanceKm: route.distanceKm, arrival: new Date(+start + route.minutes * 60000) }, origin: { ...from, label: "Start" },
    destination: { ...to, label: "Finish" }, start, waypoints: [], mode: "baseline", options: { ...DEFAULT_OPTIONS } };
  const restored = parseJourneyLibrary(encodeJourneyLibrary(saveJourney(emptyJourneyLibrary(), input, 0, "Approach", "test", start))).journeys[0].trip;
  const stage = navigationTrip(restored).stages[0];
  assert.equal(stage.approachWalkingMinutes, 16); assert.equal(stage.minutes, 26); assert.equal(stage.ridingMinutes, 10);
  assert.ok(stage.path.some(p => p.lon === 8.001)); assert.equal(stage.endGapM, 0);
  assert.equal(stage.path[0].lat, from.lat); assert.equal(stage.path.at(-1)!.lat, to.lat);
  restored.cycling!.routes![0].endpointWalking!.end!.points[0].lat = 999;
  assert.throws(() => validateSavedTrip(restored), /Invalid saved path/);
});
