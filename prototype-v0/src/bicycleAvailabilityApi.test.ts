import assert from "node:assert/strict";
import { it } from "node:test";
import { plan } from "./api.ts";
import { cyclingKey, zeroCycling } from "./cycling.ts";
import { CyclingClient } from "./cyclingClient.ts";
import { DEFAULT_OPTIONS, metrics, type Options } from "./model.ts";
import { OjpClient } from "./ojpClient.ts";
import { WalkingClient, zeroWalking } from "./walking.ts";
import { isBicyclePickup } from "./bicycleAvailability.ts";
import type { Point } from "./routing.ts";

const start = new Date("2026-11-19T08:00:00Z");
const at = (minutes: number) => new Date(+start + minutes * 60_000);
const home = { label: "Home", lat: 47.30, lon: 8.40 };
const a = { id: "A", name: "Departure station", lat: 47.301, lon: 8.40 };
const b = { id: "B", name: "Arrival station", lat: 47.305, lon: 8.41 };
const pickup = { label: "Bicycle parking behind the station", lat: 47.3054, lon: 8.4105 };
const destination = { label: "Office", lat: 47.308, lon: 8.42 };

for (const position of ["end-only", "anywhere"] as const) for (const arrival of [false, true]) {
  it(`acquires ${position} without carriage through the exact bicycle pickup (${arrival ? "arrive by" : "depart at"})`, async () => {
    const signal = new AbortController().signal, queries: any[] = [];
    const cycling = new CyclingClient(signal, async () => Response.json({ features: [] }), 0, false, null);
    const walking = new WalkingClient(signal, async () => Response.json({ code: "NoRoute" }));
    const bike = (from: Point, to: Point, minutes: number) => cycling.routes.set(cyclingKey(from, to), {
      ...zeroCycling(from, to), minutes, ridingSeconds: minutes * 60, distanceKm: minutes / 4,
      points: [from, to].map((point, index) => ({ ...point, distanceM: index * minutes * 250, elevationM: 400 })),
    });
    const walk = (from: Point, to: Point, minutes: number) => walking.routes.set(cyclingKey(from, to), {
      ...zeroWalking(from, to), minutes, distanceKm: minutes * .075,
      points: [from, to].map((point, index) => ({ ...point, distanceM: index * minutes * 75, elevationM: null })),
    });
    if (position === "anywhere") bike(home, a, 5); else walk(home, a, 6);
    if (position === "anywhere") {
      const key = cyclingKey(home, a), quicker = cycling.routes.get(key)!;
      const preferred = { ...quicker, minutes: 8, ridingSeconds: 480, distanceKm: 2,
        points: quicker.points.map((point, index) => ({ ...point, distanceM: index * 2000 })) };
      cycling.routes.set(key, preferred);
      cycling.candidateRoutes.set(key, [quicker, preferred]);
    }
    walk(b, pickup, 3); walk(pickup, b, 4);
    bike(pickup, destination, 7);
    bike(b, destination, 1); // Tempting shortcut is invalid: the bicycle is not at B.
    const options: Options = { ...DEFAULT_OPTIONS, bicycleAtOrigin: position === "anywhere", takeBikeOnTransit: false, cyclingPosition: position, bicyclePickup: pickup,
      objectives: ["fastest", "less-effort"], maxAccessMinutes: position === "anywhere" ? 5 : 10, maxEgressMinutes: 10, maxBikeMinutes: 12, maxWalkingMinutes: 10,
      ...(arrival ? { arriveBy: at(40).toISOString() } : {}) };
    const ojpClient = new OjpClient(signal, async (_url, init) => {
      const query = JSON.parse(String(init!.body)); queries.push(query);
      if (!query.arriveBy && Date.parse(query.departure) > +at(7)) return Response.json({ legs: [], warnings: [] });
      return Response.json({ legs: [{ from: a, to: b, mode: "transit", departure: at(10).toISOString(), arrival: at(30).toISOString(),
        service: "Test train", serviceName: null, direction: null, departurePlatform: null, arrivalPlatform: null }], checked: start.toISOString(), warnings: [] });
    });
    const session = await plan(home, destination, "baseline", options, signal, () => {}, () => {}, { start, gapMs: 0,
      waypoints: position === "anywhere" ? [{ ...a, label: a.name, bicycleAction: "park" }] : [],
      cyclingClient: cycling, walkingClient: walking, ojpClient, cyclingFetcher: async () => Response.json({ features: [] }),
      fetcher: async input => {
        const point = Number(new URL(String(input)).searchParams.get("x")) < 47.304 ? a : b;
        return Response.json({ stations: [{ id: point.id, name: point.name, coordinate: { x: point.lat, y: point.lon } }] });
      } });
    const journey = session.baseline.journeys[0];
    assert.ok(journey, "The checked walk-to-pickup and final ride must produce a complete journey");
    assert.equal(session.waypoints?.filter(isBicyclePickup).length, 1);
    assert.equal(+journey.arrival, +at(40));
    assert.equal(metrics(journey).bike, position === "anywhere" ? 12 : 7);
    assert.equal(metrics(journey).walk, position === "anywhere" ? 3 : 9);
    const collection = journey.transitLegs.findIndex(leg => leg.bicycleAction === "collect");
    assert.ok(collection > 0);
    assert.deepEqual(journey.transitLegs[collection].fromPoint, session.waypoints!.at(-1));
    assert.ok(journey.transitLegs.slice(collection + 1).every(leg => leg.mode !== "transit"));
    assert.ok(journey.transitLegs.some(leg => leg.walkingRoute?.to.lat === pickup.lat));
    assert.equal(journey.transitLegs.filter(leg => leg.bicycleAction === "park").length, position === "anywhere" ? 1 : 0);
    assert.ok(queries.length > 0);
    assert.ok(session.client.requests <= 18);
    assert.ok(walking.requests <= 20);
    if (arrival) assert.ok(+journey.startTime >= +start);
  });
}

for (const arriveBy of [false, true]) for (const passengerPrefix of [false, true]) {
  it(`acquires public transport after pickup with ${passengerPrefix ? "a passenger prefix" : "a direct walk to collection"} (${arriveBy ? "arrive by" : "depart at"})`, async () => {
    const c = { id: "C", name: "Onward boarding station", lat: 47.306, lon: 8.412 };
    const d = { id: "D", name: "Onward arrival station", lat: 47.329, lon: 8.43 };
    const finish = { label: "Onward destination", lat: 47.330, lon: 8.432 };
    const origin = passengerPrefix ? home : { label: "Near my bicycle", lat: 47.305, lon: 8.4108 };
    const signal = new AbortController().signal, queries: any[] = [];
    const cycling = new CyclingClient(signal, async () => Response.json({ features: [] }), 0, false, null);
    const walking = new WalkingClient(signal, async () => Response.json({ code: "NoRoute" }));
    const bike = (from: Point, to: Point, minutes: number) => cycling.routes.set(cyclingKey(from, to), {
      ...zeroCycling(from, to), minutes, ridingSeconds: minutes * 60, distanceKm: minutes / 4,
      points: [from, to].map((point, index) => ({ ...point, distanceM: index * minutes * 250, elevationM: 400 })),
    });
    const walk = (from: Point, to: Point, minutes: number) => walking.routes.set(cyclingKey(from, to), {
      ...zeroWalking(from, to), minutes, distanceKm: minutes * .075,
      points: [from, to].map((point, index) => ({ ...point, distanceM: index * minutes * 75, elevationM: null })),
    });
    walk(origin, a, 2); walk(b, pickup, 3); walk(pickup, b, 3);
    if (!passengerPrefix) walk(origin, pickup, 3);
    bike(pickup, c, 4); bike(d, finish, 5);
    const options: Options = { ...DEFAULT_OPTIONS, bicycleAtOrigin: false, bicyclePickup: pickup, takeBikeOnTransit: true,
      cyclingPosition: "anywhere", bicycleScope: "allow-uncertain", objectives: ["fastest"],
      maxAccessMinutes: 15, maxEgressMinutes: 15, maxWalkingMinutes: 10, maxBikeMinutes: 20,
      ...(arriveBy ? { arriveBy: at(55).toISOString() } : {}) };
    const ojpClient = new OjpClient(signal, async (_url, init) => {
      const query = JSON.parse(String(init!.body)); queries.push(query);
      const first = query.from.id === a.id && query.to.id === b.id;
      const onward = query.from.id === c.id && query.to.id === d.id;
      const from = first ? a : c, to = first ? b : d, departure = first ? at(10) : at(40), arrival = first ? at(20) : at(50);
      const fits = query.arriveBy ? +arrival <= Date.parse(query.departure) : +departure >= Date.parse(query.departure);
      return Response.json({ legs: (first || onward) && fits ? [{ from, to, mode: "transit", departure: departure.toISOString(),
        arrival: arrival.toISOString(), service: first ? "Passenger prefix" : "Train after collection", serviceName: null,
        direction: null, departurePlatform: null, arrivalPlatform: null }] : [], checked: start.toISOString(), warnings: [] });
    });
    const session = await plan(origin, finish, "baseline", options, signal, () => {}, () => {}, {
      start, gapMs: 0, cyclingClient: cycling, walkingClient: walking, ojpClient,
      cyclingFetcher: async () => Response.json({ features: [] }),
      fetcher: async input => {
        const latitude = Number(new URL(String(input)).searchParams.get("x"));
        const stops = latitude < 47.304 ? [a] : latitude > 47.32 ? [d] : [b, c];
        return Response.json({ stations: stops.map(stop => ({ id: stop.id, name: stop.name, coordinate: { x: stop.lat, y: stop.lon } })) });
      },
    });
    const journey = session.baseline.journeys[0];
    assert.ok(journey, "The acquisition must query and keep an onward train after collection");
    assert.ok(queries.some(query => query.from.id === c.id && query.to.id === d.id));
    const rides = journey.transitLegs.filter(leg => leg.mode === "transit");
    assert.equal(rides.at(-1)?.bicycleOnBoard, true);
    if (passengerPrefix) assert.equal(rides[0].bicycleOnBoard, false);
    assert.equal(+journey.arrival, +at(55));
    assert.ok(session.client.requests <= 18);
  });
}

it("keeps a cycling reference without timetable acquisition after the boarding allowance is exhausted", async () => {
  let timetableCalls = 0;
  const options: Options = { ...DEFAULT_OPTIONS, bicycleAtOrigin: true, bicycleCollectedAt: pickup, maxBoardings: 0 };
  const session = await plan(pickup, destination, "extended", options, new AbortController().signal, () => {}, () => {}, {
    start, gapMs: 0,
    fetcher: async () => { timetableCalls++; throw new Error("No timetable request is needed"); },
    cyclingFetcher: async () => Response.json({ features: [{ geometry: { type: "LineString",
      coordinates: [[pickup.lon, pickup.lat, 400], [destination.lon, destination.lat, 400]] },
      properties: { "track-length": 1000, "total-time": 300 } }] }),
  });
  assert.equal(timetableCalls, 0); assert.equal(session.client.requests, 0);
  assert.equal(session.baseline.journeys.length, 0); assert.equal(session.extendedComplete, true);
  assert.ok(session.cyclingComparison);
});
