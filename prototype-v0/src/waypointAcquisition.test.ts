import assert from "node:assert/strict";
import { it } from "node:test";
import { plan } from "./api.ts";
import { cyclingKey, zeroCycling, type CyclingRoute } from "./cycling.ts";
import { CyclingClient } from "./cyclingClient.ts";
import { DEFAULT_OPTIONS, metrics, type Options } from "./model.ts";
import { OjpClient } from "./ojpClient.ts";
import type { Place } from "./routing.ts";

const start = new Date("2026-11-19T08:00:00Z");
const at = (minutes: number) => new Date(+start + minutes * 60_000);
const origin: Place = { label: "A", stopId: "A", lat: 45, lon: 6 };
const via: Place = { label: "B", stopId: "B", lat: 45.1, lon: 6 };
const secondVia: Place = { label: "C", stopId: "C", lat: 45.101, lon: 6 };
const destination: Place = { label: "D", stopId: "D", lat: 45.102, lon: 6 };

function route(from: Place, to: Place, minutes: number, bike = minutes): CyclingRoute {
  return { ...zeroCycling(from, to), minutes, ridingSeconds: bike * 60,
    pushingSeconds: (minutes - bike) * 60, distanceKm: bike / 4,
    points: [from, to].map((point, index) => ({ ...point, distanceM: index * bike * 250, elevationM: 400 })) };
}

async function acquire(points: Place[], paths: CyclingRoute[][], raw: CyclingRoute[][], arrival: number,
  limits: Partial<Options> = {}) {
  const signal = new AbortController().signal;
  const cycling = new CyclingClient(signal, async () => Response.json({ features: [] }), 0, false, null);
  // Only the checked suffix paths are available; there is no cycling shortcut
  // from the origin or across a required stop.
  for (const from of points) for (const to of points)
    if (from !== to) cycling.routes.set(cyclingKey(from, to), null);
  for (let i = 0; i < paths.length; i++) {
    const key = cyclingKey(points[i + 1], points[i + 2]);
    cycling.routes.set(key, paths[i][0]);
    cycling.candidateRoutes.set(key, paths[i]);
    cycling.acquisitionCandidates.set(key, raw[i]);
  }
  const queries: { from: { id: string }; to: { id: string }; departure: string; arriveBy?: boolean }[] = [];
  const stop = (place: Place) => ({ ...place, id: place.stopId!, name: place.label });
  const ojpClient = new OjpClient(signal, async (_url, init) => {
    const query = JSON.parse(String(init!.body)); queries.push(query);
    const catches = query.from.id === "A" && query.to.id === "B" && query.arriveBy
      && Date.parse(query.departure) >= +at(arrival);
    return Response.json({ checked: start.toISOString(), warnings: [], legs: catches ? [{
      from: stop(origin), to: stop(via), mode: "transit", departure: at(80).toISOString(), arrival: at(arrival).toISOString(),
      service: "Suffix connection", serviceName: null, direction: null, departurePlatform: null, arrivalPlatform: null,
    }] : [] });
  });
  const options: Options = { ...DEFAULT_OPTIONS, objectives: ["fastest"], maxAccessMinutes: 10, maxEgressMinutes: 10,
    maxBikeMinutes: 10, maxWalkingMinutes: 1, horizonMinutes: 120, arriveBy: at(100).toISOString(), ...limits };
  const session = await plan(origin, destination, "baseline", options, signal, () => {}, () => {}, {
    start, waypoints: points.slice(1, -1), gapMs: 0, cyclingClient: cycling, ojpClient,
    cyclingFetcher: async () => Response.json({ features: [] }),
    fetcher: async () => Response.json({ stations: [] }),
  });
  return { session, queries: queries.filter(query => query.from.id === "A" && query.to.id === "B") };
}

it("acquires the arrival-95 train using an admitted 5-minute suffix instead of the selected 10-minute path", async () => {
  const selected = route(via, destination, 10), quicker = route(via, destination, 5);
  const unusable = route(via, destination, 3, 1); // Two minutes pushing exceed the one-minute walking limit.
  const { session, queries } = await acquire([origin, via, destination], [[selected, quicker]], [[selected, quicker, unusable]], 95);
  assert.deepEqual(queries.map(query => Date.parse(query.departure)), [+at(95)], "An unusable 3-minute path must not shift acquisition to 97.");
  assert.ok(session.baseline.journeys.length);
  assert.ok(session.baseline.journeys.every(journey => +journey.arrival === +at(100) && metrics(journey).bike === 5));
  assert.equal(session.network.cycling!.get(cyclingKey(via, destination))!.minutes, 10, "Acquisition must preserve the selected ordinary path.");
});

it("keeps a quicker raw suffix for acquisition without admitting it into the final policy-constrained solve", async () => {
  const selected = route(via, destination, 10), raw = route(via, destination, 5);
  const { session, queries } = await acquire([origin, via, destination], [[selected]], [[selected, raw]], 95);
  assert.deepEqual(queries.map(query => Date.parse(query.departure)), [+at(95)]);
  assert.equal(session.baseline.journeys.length, 0, "The policy-admitted 10-minute ride cannot finish by 100 after arrival 95.");
});

it("retains a slower lower-riding suffix combination when individually fastest links exceed the shared cycling budget", async () => {
  const first = [route(via, secondVia, 5), route(via, secondVia, 6, 3)];
  const last = [route(secondVia, destination, 5), route(secondVia, destination, 6, 3)];
  const { session, queries } = await acquire([origin, via, secondVia, destination], [first, last], [first, last], 89,
    { maxBikeMinutes: 8, maxWalkingMinutes: 3 });
  assert.deepEqual(queries.map(query => Date.parse(query.departure)), [+at(89)], "The quickest feasible suffix is 11 elapsed minutes and 8 riding minutes.");
  assert.ok(session.baseline.journeys.length);
  assert.ok(session.baseline.journeys.every(journey => +journey.arrival === +at(100) && metrics(journey).bike === 8));
});
