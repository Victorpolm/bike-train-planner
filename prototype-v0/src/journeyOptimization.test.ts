import assert from "node:assert/strict";
import { it } from "node:test";
import { DEFAULT_OPTIONS, categorize, emptyNetwork, metrics, objectiveComparison, solve, type Options } from "./model.ts";
import { solveWaypoints } from "./waypoints.ts";
import { journeyAllowance } from "./journeyAllowance.ts";
import { earlierJourneyStart, journeyClock } from "./journeyClock.ts";
import { requiredVisitLeg } from "./requiredVisits.ts";
import { journeyEffort, journeyTraffic, requestedObjectives, routeTraffic, trafficIntensity } from "./journeyObjectives.ts";
import { cyclingKey, zeroCycling, type CyclingRoute } from "./cycling.ts";
import type { Journey, Place, Station, TransitLeg } from "./routing.ts";

const ready = new Date("2026-11-19T07:00:00Z");
const at = (minutes: number) => new Date(+ready + minutes * 60_000);
const places: Place[] = Array.from({ length: 6 }, (_, i) => ({ label: `P${i}`, stopId: String(i), lat: 47 + i * .01, lon: 8 }));
const station = (i: number): Station => ({ ...places[i], id: String(i), name: places[i].label, distanceKm: 0, bikeMinutes: 0 });
function ride(id: string, from: number, to: number, departure: number, arrival: number): TransitLeg {
  return { mode: "transit", fromId: String(from), toId: String(to), from: `P${from}`, to: `P${to}`,
    fromPoint: places[from], toPoint: places[to], departure: at(departure), arrival: at(arrival),
    departurePlatform: null, arrivalPlatform: null, service: id, serviceName: id, direction: null };
}
function journey(id: string, departure: number, arrival: number, boardings = 1, requested = 0): Journey {
  const span = (arrival - departure) / boardings;
  const legs = Array.from({ length: boardings }, (_, i) => ride(`${id}-${i}`, 1, 4,
    departure + i * span, departure + (i + 1) * span - (i < boardings - 1 ? 3 : 0)));
  return { id, startTime: at(requested), originStation: station(1), destinationStation: station(4),
    departure: at(departure), arrival: at(arrival), trainMinutes: arrival - departure,
    waitMinutes: departure - requested, totalMinutes: arrival - requested, changes: boardings - 1,
    services: legs.map(l => l.service), transitLegs: legs };
}
function road(from: number, to: number, minutes: number, metres: number, kind: "quiet" | "busy"): CyclingRoute {
  const a = { ...places[from], distanceM: 0, elevationM: 400 }, b = { ...places[to], distanceM: metres, elevationM: 400 };
  return { ...zeroCycling(places[from], places[to]), distanceKm: metres / 1000, minutes, ridingSeconds: minutes * 60,
    points: [a, b], elevation: [a, b], sections: [{ startM: 0, endM: metres, mode: "cycle", surface: "Asphalt",
      infrastructure: kind === "quiet" ? "Separated cycleway" : "Shared with traffic", speedLimit: kind === "quiet" ? "Unknown" : "80–85 km/h",
      tags: kind === "quiet" ? { highway: "cycleway", bicycle: "yes" } : { highway: "primary", maxspeed: "80" } }] };
}
const options: Options = { ...DEFAULT_OPTIONS, objectives: ["fastest", "fewer-boardings", "less-effort"],
  maxBikeMinutes: 60, maxAccessMinutes: 30, maxEgressMinutes: 30, maxIntermediateMinutes: 20, bicycleScope: "allow-uncertain" };

it("excludes origin waiting from the common allowance while preserving the fixed services and earliest-arrival objective", () => {
  const earlyFast = journey("fast", 63, 120, 3), earlyFewer = journey("fewer", 63, 140, 2);
  const lateFast = { ...earlyFast, startTime: at(60), totalMinutes: 60, waitMinutes: 3 };
  const lateFewer = { ...earlyFewer, startTime: at(60), totalMinutes: 80, waitMinutes: 3 };
  const a = objectiveComparison([earlyFast, earlyFewer], options), b = objectiveComparison([lateFast, lateFewer], options);
  assert.equal(a.allowance, 15); assert.equal(b.allowance, 15);
  assert.deepEqual(a.pool.map(j => j.id), ["fast"]); assert.deepEqual(b.pool.map(j => j.id), ["fast"]);
  assert.equal(+journeyClock(earlyFast).departure, +at(60));
  assert.equal(earlyFast.totalMinutes, 120); assert.equal(earlyFast.transitLegs[0].departure, lateFast.transitLegs[0].departure);
  // A later service with a shorter riding duration must not replace earliest arrival.
  const shorter = journey("shorter", 118, 130);
  assert.equal(categorize([earlyFast, shorter], { ...options, objectives: ["fastest"] })[0].journey.id, "fast");
});

it("uses the same 25% cap for all criteria and stops increasing it after two hours", () => {
  assert.deepEqual([0, 40, 480, 600, 1440].map(journeyAllowance), [0, 10, 120, 120, 120]);
  const fast = journey("fast", 3, 600, 8), inside = journey("inside", 3, 720, 1), outside = journey("outside", 3, 720 + 1 / 60, 1);
  assert.equal(objectiveComparison([fast, inside, outside], options).allowance, 120);
  assert.deepEqual(objectiveComparison([fast, inside, outside], options).pool.map(j => j.id), ["fast", "inside"]);
  assert.equal(categorize([fast, inside, outside], options).find(p => p.categories.includes("Fewer boardings"))!.journey.id, "inside");
  assert.deepEqual(requestedObjectives({ objectives: ["least-cycling", "less-effort"] }), ["less-effort"]);
});

it("shows the exact reference used for the allowance when earliest arrivals tie", () => {
  const lessActive = journey("less-active-longer", 4, 100), shorter = journey("more-active-shorter", 55, 100);
  lessActive.originStation = { ...station(1), bikeMinutes: 1, cyclingRoute: road(0, 1, 1, 100, "quiet") };
  shorter.originStation = { ...station(1), bikeMinutes: 2, cyclingRoute: road(0, 1, 2, 200, "quiet") };
  const comparison = objectiveComparison([lessActive, shorter], options);
  assert.equal(comparison.fastest.id, shorter.id);
  assert.equal(comparison.clocks.get(shorter)!.journeyMinutes, 50);
  assert.equal(comparison.allowance, 12.5);
  const shown = categorize([lessActive, shorter], options).find(p => p.categories.includes("Fastest"))!.journey;
  assert.equal(shown.id, comparison.fastest.id, "Terminal Pareto pruning must not substitute a different equal-arrival reference");
});

it("does not move a required facility visit outside mapped opening hours when retiming the origin", () => {
  // ready is Thursday 08:00 Swiss local time; visit opens from 08:00 to 08:10.
  const visit = { id: "shop", name: "Shop", category: "food" as const, lat: 47, lon: 8, minutes: 5, openingHours: "Th 08:00-08:10" };
  const place = { label: visit.name, lat: visit.lat, lon: visit.lon, visit };
  const stop = requiredVisitLeg(place, +ready)!;
  assert.ok(stop);
  const raw = { ...journey("visit-before-train", 60, 90), transitLegs: [stop, ride("later-train", 1, 4, 60, 90)], legsIncludeEndpoints: true };
  const clock = journeyClock(raw);
  assert.equal(+clock.departure, +ready, "The unconstrained 08:52 departure would move the visit after closing");
  assert.equal(clock.journey, raw);
  assert.equal(earlierJourneyStart(raw, at(-5)), raw, "An earlier edit must not move a visit before opening either");
});

it("uses loss of feasible origin departure in arrive-by mode and retains the actual destination deadline", () => {
  const latest = journey("latest", 103, 160, 3), earlier = journey("earlier", 88, 160, 1), tooEarly = journey("too-early", 87, 150), misses = journey("misses", 104, 161);
  const o = { ...options, arriveBy: at(160).toISOString() };
  const comparison = objectiveComparison([latest, earlier, tooEarly, misses], o);
  assert.equal(comparison.fastest.id, "latest"); assert.equal(comparison.allowance, 15);
  assert.equal(comparison.extraTime(earlier), 15);
  assert.deepEqual(comparison.pool.map(j => j.id), ["latest", "earlier"]);
  assert.equal(categorize([latest, earlier, tooEarly, misses], o).find(p => p.categories.includes("Fewer boardings"))!.journey.id, "earlier");
});

it("can prefer a longer comfortable ride to a shorter stressful one and excludes zero riding and missing coverage", () => {
  const short = journey("short", 8, 60), long = journey("long", 13, 65), none = journey("no-bike", 3, 55), missing = journey("unknown", 8, 60);
  short.originStation = { ...station(1), bikeMinutes: 5, cyclingRoute: road(0, 1, 5, 500, "busy") };
  long.originStation = { ...station(1), bikeMinutes: 10, cyclingRoute: road(0, 1, 10, 4000, "quiet") };
  missing.originStation = { ...station(1), bikeMinutes: 5, cyclingRoute: { ...road(0, 1, 5, 500, "quiet"), sections: [] } };
  assert.ok(metrics(long).bike > metrics(short).bike);
  assert.ok(trafficIntensity(journeyTraffic(long)) < trafficIntensity(journeyTraffic(short)));
  assert.ok(journeyTraffic(missing).unknown > 0);
  const win = categorize([short, long, none, missing], { ...options, objectives: ["less-traffic"] })[0];
  assert.equal(win.journey.id, "long"); assert.deepEqual(win.categories, ["Relaxed cycling"]);
  assert.equal(categorize([none, missing], { ...options, objectives: ["less-traffic"] }).length, 0);
});

it("adds mapped crossing, exposed-track and unresolved-rail evidence across access, middle and egress exactly once", () => {
  const access = { ...road(0, 1, 5, 100, "quiet"), crossingNodes: [{ distanceM: 50, tags: { highway: "crossing" } }] };
  const plainMiddle = road(2, 3, 5, 200, "quiet"), plainEnd = road(4, 5, 5, 100, "quiet");
  const middle = { ...plainMiddle, crossingNodes: [{ distanceM: 100, tags: { railway: "level_crossing" } }],
    sections: plainMiddle.sections.map(section => ({ ...section, tags: { ...section.tags, embedded_rails: "tram" } })) };
  const end = { ...plainEnd, crossingNodes: [{ distanceM: 50, tags: { railway: "unknown" } }],
    sections: plainEnd.sections.map(section => ({ ...section, tags: { ...section.tags, cycleway: "crossing" } })) };
  const bike = (route: CyclingRoute, from: number, to: number, depart: number): TransitLeg => ({
    ...ride("cycling", from, to, depart, depart + route.minutes), mode: "bike", cyclingRoute: route,
  });
  const j = journey("all-cycling-legs", 8, 55);
  j.originStation = { ...station(1), bikeMinutes: 5, cyclingRoute: access };
  j.destinationStation = { ...station(4), bikeMinutes: 5, cyclingRoute: end };
  j.transitLegs = [ride("first", 1, 2, 8, 20), bike(middle, 2, 3, 20), ride("last", 3, 4, 28, 55)];
  const total = journeyTraffic(j);
  assert.equal(total.roadCrossings, 1); assert.equal(total.railCrossings, 1); assert.equal(total.unclassifiedCrossings, 1);
  assert.equal(total.embeddedRailM, 200); assert.equal(total.unknownRailNodes, 1); assert.equal(total.metres, 400);
  assert.equal(total.discomfort, 3 * 120 + 1.9 * 200);
  assert.equal(routeTraffic(end).discomfort, 120, "An unresolved kind cannot erase an evidenced crossing-way traversal");
  assert.equal(total.exposure, [access, middle, end].reduce((sum, route) => sum + routeTraffic(route).exposure, 0));
  assert.deepEqual(journeyTraffic({ ...j, legsIncludeEndpoints: true,
    transitLegs: [bike(access, 0, 1, 0), ...j.transitLegs, bike(end, 4, 5, 55)] }), total);
});

it("keeps unclassified rail details out of verified Relaxed and lower-stress Preferred winners while preserving Fastest", () => {
  const unknown = journey("unknown-fastest", 8, 60), known = journey("known-rail", 8, 61);
  const unclassified = { ...road(0, 1, 5, 500, "quiet"), crossingNodes: [{ distanceM: 250, tags: { railway: "unknown" } }] };
  unknown.originStation = { ...station(1), bikeMinutes: 5, cyclingRoute: unclassified };
  known.originStation = { ...station(1), bikeMinutes: 5, cyclingRoute: { ...unclassified,
    crossingNodes: [{ distanceM: 250, tags: { railway: "level_crossing" } }] } };
  const o: Options = { ...options, objectives: ["fastest", "less-traffic"], cyclingRoutePreference: "lower-stress", rainMode: true };
  assert.equal(journeyTraffic(unknown).discomfort, 0, "Do not invent a crossing or danger classification");
  assert.equal(trafficIntensity(journeyTraffic(unknown)), Infinity);
  const cards = categorize([unknown, known], o);
  assert.equal(cards.find(p => p.categories.includes("Fastest"))!.journey.id, unknown.id);
  const verified = cards.find(p => p.categories.includes("Relaxed cycling"))!;
  assert.equal(verified.journey.id, known.id); assert.ok(verified.categories.includes("Preferred cycling"));
  assert.match(verified.explanations!.join(" "), /1 rail crossing/);
  assert.doesNotMatch(verified.explanations!.join(" "), /0\.45/);

  const muddy = { ...unknown, originStation: { ...unknown.originStation, cyclingRoute: { ...unclassified,
    sections: unclassified.sections.map(section => ({ ...section, surface: "Earth" as const, tags: { ...section.tags, surface: "mud" } })) } } };
  const laterFirm = { ...known, id: "unknown-firm", originStation: unknown.originStation };
  const unverified = categorize([muddy, laterFirm], o);
  assert.deepEqual(unverified.map(p => p.categories), [["Fastest"]], "A secondary rain preference must not bypass missing rail evidence");
});

it("preserves the route with classified rail evidence through both search dominance paths", () => {
  const known = road(0, 1, 5, 500, "quiet"), unknown = { ...known,
    crossingNodes: [{ distanceM: 250, tags: { railway: "unknown" } }] };
  const n = emptyNetwork();
  for (const i of [1, 4]) n.stops.set(String(i), station(i));
  const train = ride("same-train", 1, 4, 8, 60);
  n.edges.set(train.service, { id: train.service, from: "1", to: "4", leg: train });
  n.cycling = new Map([[cyclingKey(known.from, known.to), unknown]]);
  n.cyclingVariants = new Map([[cyclingKey(known.from, known.to), [unknown, known]]]);
  const o: Options = { ...options, objectives: ["fastest", "less-traffic"], cyclingRoutePreference: "lower-stress" };
  for (const withVisits of [false, true]) {
    const result = withVisits ? solveWaypoints(n, [places[0], places[4]], ready, o, "baseline")
      : solve(n, places[0], places[4], ready, o, "baseline");
    assert.equal(result.limited, false);
    const winner = categorize(result.journeys, o).find(p => p.categories.includes("Relaxed cycling"))!.journey;
    assert.ok(winner.originStation.cyclingRoute === known || winner.transitLegs.some(leg => leg.cyclingRoute === known));
    assert.equal(journeyTraffic(winner).unknownRailNodes, 0);
  }
});

it("counts pushing and carrying independently from riding and never treats absent elevation as easy terrain", () => {
  const flat = journey("flat", 13, 60), handling = journey("handling", 13, 60), unknown = journey("unknown", 8, 55);
  flat.originStation = { ...station(1), bikeMinutes: 10, cyclingRoute: road(0, 1, 10, 1000, "quiet") };
  handling.originStation = { ...station(1), bikeMinutes: 5, walkMinutes: 5,
    cyclingRoute: { ...road(0, 1, 10, 1000, "quiet"), ridingSeconds: 300, pushingSeconds: 180, carryingSeconds: 120 } };
  unknown.originStation = { ...station(1), bikeMinutes: 5, cyclingRoute: { ...road(0, 1, 5, 1000, "quiet"), ascentM: null, elevationCoverage: .5 } };
  assert.equal(journeyEffort(flat).score, 10);
  assert.deepEqual(journeyEffort(handling), { score: 19, riding: 5, walking: 5, carrying: 2, ascent: 0, unknown: 0 });
  assert.equal(journeyEffort(unknown).unknown, 1);
  assert.equal(categorize([flat, handling, unknown], { ...options, objectives: ["less-effort"] })[0].journey.id, "flat");
});

it("keeps explicit objectives and allows only one subordinate cycling comparison instead of legacy extra cards", () => {
  const steep = journey("steep", 8, 60), flat = journey("flat", 13, 65);
  steep.originStation = { ...station(1), bikeMinutes: 5,
    cyclingRoute: { ...road(0, 1, 5, 1000, "busy"), ascentM: 200, elevation: [
      { ...places[0], distanceM: 0, elevationM: 400 }, { ...places[1], distanceM: 1000, elevationM: 600 },
    ] } };
  flat.originStation = { ...station(1), bikeMinutes: 10, cyclingRoute: road(0, 1, 10, 1000, "quiet") };
  const o: Options = { ...options, objectives: ["fastest", "less-effort"], endpointPreference: "both",
    hills: { mode: "gentler", maxUphillPercent: 6, extraMinutes: 15 }, climbOptimization: true };
  assert.deepEqual(new Set(categorize([steep, flat], o).flatMap(p => p.categories)), new Set(["Fastest", "Less effort", "Preferred cycling"]));
  assert.equal(categorize([steep, flat], o).filter(p => p.categories.includes("Preferred cycling")).length, 1);
  const legacy = categorize([steep, flat], { ...o, objectives: undefined }).flatMap(p => p.categories);
  assert.ok(legacy.includes("Gentlest cycling")); assert.ok(legacy.includes("Reduce climbing"));
});

it("combines ordinary access with a relaxed intermediate ride without missing the fixed trains", () => {
  const n = emptyNetwork();
  for (const i of [1, 2, 3, 4]) n.stops.set(String(i), station(i));
  for (const l of [ride("first", 1, 2, 5, 20), ride("second", 3, 4, 31, 50)]) n.edges.set(l.service, { id: l.service, from: l.fromId!, to: l.toId!, leg: l });
  const ordinaryAccess = road(0, 1, 2, 500, "busy"), quietAccess = road(0, 1, 4, 600, "quiet");
  const ordinaryMiddle = road(2, 3, 5, 1000, "busy"), quietMiddle = road(2, 3, 8, 2000, "quiet");
  const ordinaryEnd = road(4, 5, 2, 500, "busy"), quietEnd = road(4, 5, 4, 700, "quiet");
  n.cycling = new Map([ordinaryAccess, ordinaryMiddle, ordinaryEnd].map(r => [cyclingKey(r.from, r.to), r]));
  n.cyclingVariants = new Map([[ordinaryAccess, quietAccess], [ordinaryMiddle, quietMiddle], [ordinaryEnd, quietEnd]].map(rs => [cyclingKey(rs[0].from, rs[0].to), rs]));
  const o = { ...options, objectives: ["fastest", "less-traffic"] as const };
  for (const withVisit of [false, true]) {
    const result = withVisit ? solveWaypoints(n, [places[0], places[2], places[5]], ready, o, "extended")
      : solve(n, places[0], places[5], ready, o, "extended");
    assert.equal(result.limited, false);
    const winner = categorize(result.journeys, o).find(p => p.categories.includes("Relaxed cycling"))!.journey;
    assert.deepEqual(winner.services, ["first", "second"]);
    assert.ok(winner.transitLegs.some(l => l.cyclingRoute === quietMiddle));
    assert.ok(winner.originStation.cyclingRoute === ordinaryAccess || winner.transitLegs.some(l => l.cyclingRoute === ordinaryAccess));
    assert.equal(metrics(winner).boardings, 2);
    assert.ok(result.journeys.length >= 2, "ordinary and mixed comfort choices must both survive");
  }
});

it("does not improve comfort by padding an unchanged stressful path with comfortable metres", () => {
  const short = journey("z-short", 8, 60), padded = journey("a-padded", 8, 60);
  const busy = road(0, 1, 5, 500, "busy"), quiet = road(0, 1, 5, 1000, "quiet");
  short.originStation = { ...station(1), bikeMinutes: 5, cyclingRoute: busy };
  padded.originStation = { ...station(1), bikeMinutes: 5, cyclingRoute: { ...busy, distanceKm: 1.5,
    sections: [...busy.sections, ...quiet.sections.map(s => ({ ...s, startM: s.startM + 500, endM: s.endM + 500 }))] } };
  assert.equal(trafficIntensity(journeyTraffic(short)), trafficIntensity(journeyTraffic(padded)));
  assert.equal(categorize([padded, short], { ...options, objectives: ["less-traffic"] })[0].journey.id, short.id);
});

it("preserves the shorter equal-time comfortable path through search dominance instead of keeping the first padded candidate", () => {
  const padded = road(0, 1, 5, 1200, "quiet"), direct = road(0, 1, 5, 600, "quiet");
  // A synthetic quiet out-and-back adds no discomfort and stays in the same
  // rounded minute bin. It must lose even when it is the provider's first path.
  padded.points = [{ ...padded.points[0] }, { ...padded.points[0], lon: 8.001, distanceM: 300 },
    { ...padded.points[0], distanceM: 600 }, { ...padded.points[1] }];
  const n = emptyNetwork();
  for (const i of [1, 4]) n.stops.set(String(i), station(i));
  const train = ride("same-train", 1, 4, 8, 60);
  n.edges.set(train.service, { id: train.service, from: "1", to: "4", leg: train });
  n.cycling = new Map([[cyclingKey(padded.from, padded.to), padded]]);
  n.cyclingVariants = new Map([[cyclingKey(padded.from, padded.to), [padded, direct]]]);
  for (const arriveBy of [undefined, at(60).toISOString()]) for (const withVisits of [false, true]) {
    const o: Options = { ...options, objectives: ["less-traffic"], minBikeMinutes: 5, arriveBy };
    const result = withVisits ? solveWaypoints(n, [places[0], places[4]], ready, o, "baseline")
      : solve(n, places[0], places[4], ready, o, "baseline");
    assert.equal(result.limited, false);
    const winner = categorize(result.journeys, o).find(p => p.categories.includes("Relaxed cycling"))!.journey;
    assert.ok(winner.originStation.cyclingRoute === direct || winner.transitLegs.some(leg => leg.cyclingRoute === direct),
      `Equal rounded minutes and discomfort must not erase the shorter path (${arriveBy ? "arrive-by" : "depart-at"}, ${withVisits ? "staged" : "ordinary"})`);
    assert.equal(metrics(winner).bike, 5, "Keep the whole-journey minimum riding requirement");
  }
});

it("preserves actual journey duration before active-time tie breaks for equal-arrival relaxed alternatives", () => {
  const fast = journey("fast-reference", 8, 90), lessActive = journey("less-active-longer", 8, 100), shorter = journey("more-active-shorter", 30, 100);
  fast.originStation = { ...station(1), bikeMinutes: 5, cyclingRoute: road(0, 1, 5, 500, "busy") };
  lessActive.originStation = { ...station(1), bikeMinutes: 5, cyclingRoute: road(0, 1, 5, 500, "quiet") };
  shorter.originStation = { ...station(1), bikeMinutes: 6, cyclingRoute: road(0, 1, 6, 700, "quiet") };
  const o: Options = { ...options, objectives: ["fastest", "less-traffic"] };
  const comparison = objectiveComparison([fast, lessActive, shorter], o);
  assert.equal(comparison.fastest.id, fast.id);
  assert.ok(comparison.clocks.get(shorter)!.journeyMinutes < comparison.clocks.get(lessActive)!.journeyMinutes);
  const cards = categorize([fast, lessActive, shorter], o);
  assert.equal(cards.find(p => p.categories.includes("Fastest"))!.journey.id, fast.id);
  assert.equal(cards.find(p => p.categories.includes("Relaxed cycling"))!.journey.id, shorter.id,
    "Terminal dominance must preserve the documented actual-time tie break, not just active minutes");
});

it("preserves the later feasible origin departure through an equal-arrival interchange in both solver paths", () => {
  const n = emptyNetwork();
  for (const i of [1, 2, 3, 4]) n.stops.set(String(i), station(i));
  for (const train of [ride("early-slow", 1, 3, 8, 40), ride("later-quick", 2, 3, 30, 40), ride("onward", 3, 4, 43, 60)])
    n.edges.set(train.service, { id: train.service, from: train.fromId!, to: train.toId!, leg: train });
  const lessActive = road(0, 1, 5, 500, "quiet"), shorterTrip = road(0, 2, 6, 700, "quiet");
  n.cycling = new Map([lessActive, shorterTrip].map(route => [cyclingKey(route.from, route.to), route]));
  const o: Options = { ...options, objectives: ["fastest", "less-traffic"] };
  for (const withVisits of [false, true]) {
    const result = withVisits ? solveWaypoints(n, [places[0], places[4]], ready, o, "baseline")
      : solve(n, places[0], places[4], ready, o, "baseline");
    assert.equal(result.limited, false);
    const winner = categorize(result.journeys, o).find(p => p.categories.includes("Relaxed cycling"))!.journey;
    assert.equal(winner.services[0], "later-quick",
      `The later first service leaves less actual travel time before the same onward train (${withVisits ? "staged" : "ordinary"})`);
    assert.equal(+journeyClock(winner).departure, +at(21));
    assert.equal(journeyClock(winner).journeyMinutes, 39);
  }
});

it("keeps flexible access separate from an already timed walking prefix until first boarding", () => {
  const n = emptyNetwork();
  for (const i of [0, 1, 4]) n.stops.set(String(i), station(i));
  const timedWalk: TransitLeg = { ...ride("fixed-walk", 0, 1, 5, 10), mode: "walk" };
  const train = ride("onward", 1, 4, 30, 60);
  for (const leg of [timedWalk, train]) n.edges.set(leg.service, { id: leg.service, from: leg.fromId!, to: leg.toId!, leg });
  const flexible = road(0, 1, 10, 1000, "quiet");
  n.cycling = new Map([[cyclingKey(flexible.from, flexible.to), flexible]]);
  const o: Options = { ...options, objectives: ["fastest"], maxEgressMinutes: 0 };
  for (const withVisits of [false, true]) {
    const result = withVisits ? solveWaypoints(n, [places[0], places[4]], ready, o, "baseline")
      : solve(n, places[0], places[4], ready, o, "baseline");
    assert.equal(result.limited, false);
    const winner = categorize(result.journeys, o)[0].journey;
    assert.ok(!winner.transitLegs.some(leg => leg.service === "fixed-walk"));
    assert.equal(+journeyClock(winner).departure, +at(17), "Flexible access can start later than the fixed 07:05 walk");
  }
});

it("protects fewest turns before secondary hills and rejects repeated spending of the global allowance", () => {
  const fast = journey("fast", 8, 60), simple = journey("simple", 8, 65), flatter = journey("flatter", 8, 70), outside = journey("outside", 8, 80);
  for (const [j, turns, ascent] of [[fast, 3, 100], [simple, 1, 100], [flatter, 2, 0], [outside, 1, 0]] as const) {
    const path = road(0, 1, 5, 1000, "quiet");
    j.originStation = { ...station(1), bikeMinutes: 5, cyclingRoute: { ...path, turnCount: turns, ascentM: ascent,
      elevation: [{ ...places[0], distanceM: 0, elevationM: 400 }, { ...places[1], distanceM: 1000, elevationM: 400 + ascent }] } };
  }
  const o: Options = { ...options, objectives: ["fastest"], cyclingRoutePreference: "simplest",
    hills: { mode: "gentler", maxUphillPercent: 6, extraMinutes: 60 } };
  const cards = categorize([fast, simple, flatter, outside], o);
  assert.equal(cards.find(p => p.categories.includes("Fastest"))!.journey.id, "fast");
  assert.equal(cards.find(p => p.categories.includes("Preferred cycling"))!.journey.id, "simple");
  assert.equal(objectiveComparison([fast, simple, flatter, outside], o).allowance, 15);
  assert.ok(!cards.some(p => p.journey.id === "outside"));
});

it("uses rain as a subordinate trip preference and does not worsen a selected effort objective", () => {
  const mud = journey("mud", 8, 60), firm = journey("firm", 9, 65), unknown = journey("unknown", 8, 60);
  const softPath = road(0, 1, 5, 1000, "quiet"), firmPath = road(0, 1, 6, 1000, "quiet");
  mud.originStation = { ...station(1), bikeMinutes: 5, cyclingRoute: { ...softPath,
    sections: softPath.sections.map(s => ({ ...s, surface: "Earth", tags: { ...s.tags, surface: "ground" } })) } };
  firm.originStation = { ...station(1), bikeMinutes: 6, cyclingRoute: firmPath };
  unknown.originStation = { ...station(1), bikeMinutes: 5, cyclingRoute: { ...softPath,
    sections: softPath.sections.map(s => ({ ...s, surface: "Unknown" })) } };
  const o: Options = { ...options, rainMode: true, objectives: ["fastest", "less-effort"] };
  const cards = categorize([mud, firm, unknown], o);
  assert.equal(cards.find(p => p.categories.includes("Preferred cycling"))!.journey.id, "firm");
  assert.equal(journeyEffort(cards.find(p => p.categories.includes("Less effort"))!.journey).score, 5);
  assert.equal(cards.filter(p => p.categories.includes("Preferred cycling")).length, 1);
  assert.ok(!categorize([mud, firm], { ...o, objectives: ["less-effort"] }).some(p => p.categories.includes("Preferred cycling")));
});
