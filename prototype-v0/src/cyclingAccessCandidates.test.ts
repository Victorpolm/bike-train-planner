import assert from "node:assert/strict";
import { it } from "node:test";
import { CyclingClient } from "./cyclingClient.ts";
import { cyclingAccessSearchMetres, parseCyclingAccessCandidates } from "./cyclingAccessCandidates.ts";
import { haversineKm, type Point } from "./routing.ts";
import { cyclingEffort, cyclingTravelPoints } from "./cycling.ts";
import { DEFAULT_HILLS } from "./hills.ts";
import { DEFAULT_OPTIONS } from "./model.ts";
import { emptyJourneyLibrary, encodeJourneyLibrary, parseJourneyLibrary, saveJourney } from "./savedJourneys.ts";
import { navigationTrip, type NavigationInput } from "./navigation.ts";

const a = { lat: 47, lon: 8 }, b = { lat: 47.05, lon: 8 };
const near = { lat: 47, lon: 8.001 }, farther = { lat: 47, lon: 8.002 };
function geometry(x: Point, y: Point, tags?: string) {
  return { features: [{ geometry: { type: "LineString", coordinates: [[x.lon, x.lat], [y.lon, y.lat]] },
    properties: { "track-length": haversineKm(x, y) * 1000, "total-time": 1200,
      ...(tags ? { messages: [["Longitude", "Latitude", "WayTags"], [y.lon * 1e6, y.lat * 1e6, tags]] } : {}) } }] };
}
function foot(x: Point, y: Point, duration = 300, mode = "walking") {
  const mid = { lat: (x.lat + y.lat) / 2 + .0001, lon: (x.lon + y.lon) / 2 };
  const distance = (haversineKm(x, mid) + haversineKm(mid, y)) * 1000;
  return { code: "Ok", routes: [{ distance, duration, geometry: { type: "LineString", coordinates: [[x.lon, x.lat], [mid.lon, mid.lat], [y.lon, y.lat]] },
    legs: [{ steps: [{ mode }] }] }] };
}
const nearest = (...points: Point[]) => ({ code: "Ok", waypoints: points.map((p, i) => ({ location: [p.lon, p.lat], name: `Path ${i + 1}` })) });
function coordinates(input: RequestInfo | URL): Point[] {
  const url = new URL(String(input));
  const text = url.hostname === "brouter.de" ? url.searchParams.get("lonlats")! : url.pathname.split("/").at(-1)!;
  return text.split(/[|;]/).map(pair => { const [lon, lat] = pair.split(",").map(Number); return { lon, lat }; });
}
const noFoot = () => Response.json({ code: "NoRoute", message: "Impossible route between points" }, { status: 400 });
const missing = () => new Response("from-position not mapped", { status: 400 });
function client(fetcher: typeof fetch, streets: typeof fetch, minutes = 60) {
  return new CyclingClient(new AbortController().signal, fetcher, 0, false, streets, undefined, undefined, null,
    DEFAULT_HILLS, false, false, false, false, minutes);
}

it("orders and deduplicates nearby candidates within a time-derived reach without trusting provider distances", () => {
  const result = parseCyclingAccessCandidates({ code: "Ok", waypoints: [
    { location: [farther.lon, farther.lat], distance: 0 }, { location: [near.lon, near.lat] },
    { location: [near.lon + .000001, near.lat] }, { location: [Infinity, 47] }, { location: [8, 49] }
  ] }, a, 5);
  assert.deepEqual(result.map(c => c.point), [near, farther]);
  assert.ok(result[0].distanceM > 70); assert.equal(cyclingAccessSearchMetres(20), 1875);
  assert.deepEqual(parseCyclingAccessCandidates(nearest(farther), a, 1), []);
  assert.throws(() => parseCyclingAccessCandidates({ code: "InvalidQuery" }, a, 60));
});

it("tries a second reachable anchor after real HTTP 400 pedestrian NoRoute, preserving geometry and exact pins", async () => {
  const inaccessible = { lat: 47.001, lon: 8 }, bicycle: Point[][] = [], streets: string[] = [];
  const c = client(async input => {
    const pair = coordinates(input); bicycle.push(pair);
    return Response.json(geometry(bicycle.length <= 2 ? inaccessible : pair[0], b));
  }, async input => {
    streets.push(String(input));
    if (String(input).includes("/nearest/")) return Response.json(nearest(near, farther));
    const [from, to] = coordinates(input);
    assert.deepEqual(from, a);
    return to.lon === farther.lon ? Response.json(foot(from, to)) : noFoot();
  });
  const route = await c.route(a, b);
  assert.ok(route); assert.equal(route.from, a); assert.equal(route.to, b);
  assert.deepEqual(bicycle[2], [farther, b]); assert.equal(bicycle.length, 3);
  assert.equal(streets.length, 4); assert.equal(c.requests, 7);
  assert.equal(route.endpointWalking?.start?.minutes, 5);
  assert.equal(route.minutes, 25); assert.equal(cyclingEffort(route).walk, 5);
  assert.ok(cyclingTravelPoints(route).some(p => p.lat === 47.0001));
  assert.equal(route.points[0].lon, farther.lon); assert.equal(c.failedLinks.size, 0);
  assert.match(route.preferenceNote!, /unverified/);
  assert.equal(await c.route(a, b), route); assert.equal(c.requests, 7);
});

it("requires a usable onward bicycle core and continues when the first walked-to candidate is disconnected", async () => {
  let cycles = 0;
  const c = client(async input => {
    cycles++;
    if (cycles <= 2) return missing();
    const [from] = coordinates(input);
    return from.lon === near.lon ? new Response("no track found", { status: 400 }) : Response.json(geometry(from, b));
  }, async input => String(input).includes("/nearest/") ? Response.json(nearest(near, farther))
    : Response.json(foot(...coordinates(input) as [Point, Point])));
  const route = await c.route(a, b);
  assert.ok(route); assert.equal(route.points[0].lon, farther.lon);
  assert.equal(cycles, 4); assert.equal(c.requests, 7);
});

it("prefers a farther candidate with five minutes of checked walking over a closer forty-minute detour", async () => {
  const inaccessible = { lat: 47.001, lon: 8 }; let cycles = 0;
  const c = client(async input => Response.json(geometry(++cycles <= 2 ? inaccessible : coordinates(input)[0], b)), async input => {
    if (String(input).includes("/nearest/")) return Response.json(nearest(near, farther));
    const [from, to] = coordinates(input);
    if (to.lat === inaccessible.lat) return noFoot();
    return Response.json(foot(from, to, to.lon === near.lon ? 2400 : 300));
  });
  const route = await c.route(a, b); assert.ok(route);
  assert.equal(route.points[0].lon, farther.lon); assert.equal(route.connectorMinutes, 5);
  assert.equal(cycles, 3); assert.equal(c.requests, 7);
});

it("retains a checked walking candidate when an optional later check fails or exhausts the exploration allowance", async () => {
  for (const kind of ["service", "budget"]) {
    const inaccessible = { lat: 47.001, lon: 8 }; let cycles = 0, laterCalls = 0;
    const c = client(async input => Response.json(geometry(++cycles <= 2 ? inaccessible : coordinates(input)[0], b)), async input => {
      if (String(input).includes("/nearest/")) return Response.json(nearest(near, farther));
      const [from, to] = coordinates(input);
      if (to.lat === inaccessible.lat) return noFoot();
      if (to.lon === farther.lon) { laterCalls++; return new Response("busy", { status: 503 }); }
      return Response.json(foot(from, to));
    });
    if (kind === "budget") c.requests = 26;
    const route = await c.route(a, b); assert.ok(route, kind);
    assert.equal(route.points[0].lon, near.lon); assert.equal(cycles, 3);
    assert.equal(laterCalls, kind === "budget" ? 0 : 1);
    assert.equal(c.requests, kind === "budget" ? 32 : 7);
  }
});

it("preserves the existing station residual policy at the untouched opposite endpoint", async () => {
  const station = { ...b, stopId: "8503000" }, endAnchor = { ...b, lat: b.lat - .00021 }; let cycles = 0;
  const c = client(async input => {
    if (++cycles <= 2) return missing();
    assert.equal(new URL(String(input)).searchParams.get("profile:waypointCatchingRange"), "30");
    return Response.json(geometry(near, endAnchor));
  }, async input => String(input).includes("/nearest/") ? Response.json(nearest(near)) : Response.json(foot(a, near)));
  const route = await c.route(a, station);
  assert.ok(route); assert.equal(route.to, station); assert.equal(route.endpointWalking?.end, undefined);
  assert.ok(route.approximateStationAccess?.end! > 20); assert.ok(route.approximateStationAccess?.end! < 30);
  assert.equal(route.endpointWalking?.start?.minutes, 5); assert.equal(c.requests, 5);
});

it("accepts a mapped approach beyond 1 km within the user time allowance and preserves it through saving/navigation", async () => {
  const anchor = { lat: 47.013, lon: 8 }; let cycles = 0, nearestCalls = 0;
  const c = client(async input => ++cycles <= 2 ? missing() : Response.json(geometry(coordinates(input)[0], b)), async input => {
    if (String(input).includes("/nearest/")) { nearestCalls++; assert.equal(new URL(String(input)).searchParams.get("radiuses"), "2343.75"); return Response.json(nearest(anchor)); }
    return Response.json(foot(...coordinates(input) as [Point, Point], 1200));
  }, 25);
  const route = await c.route(a, b); assert.ok(route);
  assert.ok(route.startGapM > 1000); assert.equal(route.connectorMinutes, 20); assert.equal(route.minutes, 40);
  assert.equal(nearestCalls, 1); assert.equal(cycles, 3); assert.equal(c.requests, 5);
  assert.equal(c.fork(new AbortController().signal).endpointApproachMinutes, 25);
  const start = new Date("2026-11-29T10:22:00Z");
  const input: NavigationInput = { key: "long-access", journey: null, cycling: { routes: [route], minutes: route.minutes,
    distanceKm: route.distanceKm, arrival: new Date(+start + route.minutes * 60000) }, origin: { ...a, label: "Start" },
    destination: { ...b, label: "Finish" }, start, waypoints: [], mode: "baseline", options: { ...DEFAULT_OPTIONS } };
  const trip = parseJourneyLibrary(encodeJourneyLibrary(saveJourney(emptyJourneyLibrary(), input, 0, "Long access", "test", start))).journeys[0].trip;
  const stage = navigationTrip(trip).stages[0];
  assert.equal(stage.minutes, 40); assert.equal(stage.approachWalkingMinutes, 20);
  assert.equal(stage.path[0].lat, a.lat); assert.equal(stage.path.at(-1)!.lat, b.lat);
  assert.ok(stage.path.length > route.points.length);
});

it("offers only an unverified side when its residual foot gap remains too large, without relocating either endpoint", async () => {
  const startAnchor = { lat: 47.001, lon: 8 }, endAnchor = { lat: 47.049, lon: 8 };
  const calls: Point[][] = [];
  const c = client(async () => Response.json(geometry(startAnchor, endAnchor)), async input => {
    if (String(input).includes("/nearest/")) return Response.json(nearest(endAnchor));
    const pair = coordinates(input); calls.push(pair);
    return Response.json(pair[0].lat === a.lat ? foot(pair[0], pair[1])
      : foot(pair[0], { ...pair[1], lat: pair[1].lat + .0004 }));
  });
  assert.equal(await c.route(a, b), null);
  assert.deepEqual(calls, [[a, startAnchor], [endAnchor, b]]);
  const failure = [...c.failedLinks.values()][0];
  assert.equal(failure.from, a); assert.equal(failure.to, b);
  assert.equal(failure.nearbyAccess?.start, undefined);
  assert.deepEqual(failure.nearbyAccess?.end?.point, endAnchor);
  assert.equal(c.requests, 5);
});

it("requires a successful bicycle core before suggesting an anchor with unverified pedestrian access", async () => {
  let cycles = 0;
  const c = client(async () => ++cycles <= 2 ? missing() : Response.json(geometry(near, b)), async input => {
    if (String(input).includes("/nearest/")) return Response.json(nearest(near));
    return Response.json(foot({ ...a, lat: a.lat + .0004 }, near));
  });
  assert.equal(await c.route(a, b), null);
  assert.equal(cycles, 3); assert.equal(c.requests, 5);
  const failure = [...c.failedLinks.values()][0];
  assert.deepEqual(failure.nearbyAccess?.start?.point, near); assert.equal(failure.nearbyAccess?.end, undefined);
  assert.ok(failure.nearbyAccess!.start!.distanceM > 30);
});

it("rejects hidden ferry approaches and never searches nearby anchors to bypass a mapped bicycle ban", async () => {
  const c = client(async () => Response.json(geometry(near, b)), async input => String(input).includes("/nearest/")
    ? Response.json(nearest(near)) : Response.json(foot(a, near, 300, "ferry")));
  assert.equal(await c.route(a, b), null);
  let streets = 0;
  const banned = client(async () => Response.json(geometry(a, b, "highway=path bicycle=no foot=no")), async () => { streets++; throw new Error("No workaround"); });
  assert.equal(await banned.route(a, b), null); assert.equal(streets, 0);
  assert.ok(banned.failureKinds.has("no-route"));
  assert.equal([...banned.failedLinks.values()][0].nearbyAccess, undefined);
});

it("does not invoke nearest recovery after 429, and reports a partial budget as a limit rather than no path", async () => {
  const urls: string[] = [];
  const busy = client(async () => new Response("busy", { status: 429, headers: { "Retry-After": "60" } }), async input => {
    urls.push(String(input)); return Response.json({ code: "NoRoute" });
  });
  assert.equal(await busy.route(a, b), null); assert.ok(busy.failureKinds.has("service"));
  assert.ok(urls.every(url => !url.includes("/nearest/")));
  const limited = client(async () => missing(), async input => {
    assert.match(String(input), /\/nearest\//); return Response.json(nearest(near));
  });
  limited.requests = 29;
  assert.equal(await limited.route(a, b), null); assert.equal(limited.requests, 32);
  const failure = [...limited.failedLinks.values()][0];
  assert.equal(failure.kind, "limit"); assert.match(failure.message, /remain unchecked/);
});
