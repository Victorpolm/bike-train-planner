import assert from "node:assert/strict";
import { it } from "node:test";
import { readFileSync } from "node:fs";
import { parseCyclingRoute, type CyclingRoute } from "./cycling.ts";
import { chooseCyclingRoute, cyclingDetourMinutes } from "./cyclingPreferences.ts";
import { COMFORT_THRESHOLD, embeddedRailMetres, rainExposure, railCrossings, roadCrossings, routeDiscomfort, routeStress, stressEvidence, unclassifiedCrossings } from "./cyclingStress.ts";
import { DEFAULT_HILLS } from "./hills.ts";

const from = { lon: 8, lat: 47 }, to = { lon: 8, lat: 47.002 };
const road = "highway=residential surface=asphalt", path = "highway=cycleway surface=asphalt";
function sample(first: string, second = first, node = "", hints: number[][] = [], seconds = 120): CyclingRoute {
  const messages = [["Longitude", "Latitude", "WayTags", "NodeTags"],
    [8000000, 47001000, first, node], [8000000, 47002000, second, ""]];
  return parseCyclingRoute({ features: [{ geometry: { type: "LineString", coordinates: [[8, 47], [8, 47.001], [8, 47.002]] },
    properties: { "total-time": seconds, "track-length": 222, messages, voicehints: hints } }] }, from, to, 0);
}
const score = (tags: string) => routeStress(sample(tags));
it("ranks 30 below 50 below 80 on the same road, with directional, zone and unknown limits", () => {
  const speed = (extra: string) => score(road + " " + extra);
  assert.ok(speed("maxspeed=30") < speed("maxspeed=50"));
  assert.ok(speed("maxspeed=50") < speed("maxspeed=80"));
  assert.equal(speed("zone:maxspeed=CH:30"), speed("maxspeed=30"));
  assert.equal(speed("maxspeed=50 zone:maxspeed=CH:30"), speed("maxspeed=50"));
  const directional = "maxspeed:forward=30 maxspeed:backward=80";
  assert.equal(speed(directional), speed("maxspeed=30"));
  assert.equal(speed(directional + " reversedirection=yes"), speed("maxspeed=80"));
  assert.ok(speed("maxspeed=30 maxspeed:conditional=50") > speed("maxspeed=30"));
});
it("distinguishes lorry designation, permission, traffic estimates and a physically separated lane", () => {
  assert.ok(score(road + " hgv=designated") > score(road));
  assert.equal(score(road + " hgv=yes"), score(road));
  assert.ok(score(road + " estimated_traffic_class=7") > score(road));
  assert.ok(score(road + " maxspeed=30 cycleway=lane") > score(road + " maxspeed=80 hgv=designated cycleway=track"));
  assert.equal(score(road + " cycleway=track"), score(road + " cycleway=track hgv=designated maxspeed=80"));
  assert.ok(score(road + " cycleway=separate") > score(road + " cycleway=track"));
});
it("rewards forest or water on rideable motor-free paths and checks conflicting access", () => {
  const shared = "highway=path surface=compacted bicycle=designated foot=yes motor_vehicle=no";
  for (const setting of ["estimated_forest_class=5", "estimated_river_class=4"]) {
    assert.ok(score(shared + " " + setting) < score(path));
    assert.ok(score(path + " " + setting) < score(path));
    assert.equal(score(road + " " + setting), score(road));
    assert.equal(score(shared + " motorcar=destination " + setting), score(shared + " motorcar=destination"));
    assert.equal(score(shared + " motor_vehicle:conditional=delivery " + setting), score(shared + " motor_vehicle:conditional=delivery"));
    assert.equal(score(shared + " bicycle=no " + setting), score(shared + " bicycle=no"));
    assert.equal(score(shared + " smoothness=impassable " + setting), score(shared + " smoothness=impassable"));
  }
});
it("resolves motor-access overrides from the specific mode to vehicle and general access", () => {
  const shared = "highway=path surface=compacted bicycle=yes";
  const forest = " estimated_forest_class=5";
  for (const access of ["access=no vehicle=yes", "motor_vehicle=no psv=yes", "motor_vehicle=no bus:conditional=yes"]) {
    assert.equal(score(shared + " " + access + forest), score(shared + " " + access));
  }
  const closed = shared + " access=yes vehicle=yes motor_vehicle=no";
  assert.ok(score(closed + forest) < score(closed));
});
it("counts each mapped crossing once, including split ways, and ignores longitudinal and grade-separated encounters", () => {
  const crossing = path + " cycleway=crossing", node = "highway=crossing crossing=traffic_signals";
  const plain = sample(path), cross = sample(path, path, node);
  assert.equal(roadCrossings(cross), 1);
  assert.equal(roadCrossings(sample(crossing, crossing, node)), 1);
  assert.equal(roadCrossings(sample(road, road, node)), 0);
  assert.equal(roadCrossings(sample(path, path + " bridge=yes", node)), 0);
  assert.equal(roadCrossings(sample(path, path, "railway=level_crossing highway=crossing")), 0);
  assert.equal(roadCrossings(sample(road, road, "estimated_crossing_class=6")), 1);
  assert.ok(routeStress(cross) > routeStress(plain));
});
it("penalizes an evidenced left turn across opposing traffic without counting ordinary bends, one-way turns or protected turns", () => {
  const main = "highway=secondary surface=asphalt oneway=no", turn = [[1, 2]];
  assert.equal(roadCrossings(sample(main, road, "", turn)), 1);
  assert.equal(roadCrossings(sample(main, road, "", [[1, 5]])), 0);
  assert.equal(roadCrossings(sample(main, main, "", turn)), 0);
  assert.equal(roadCrossings(sample(main + " oneway=yes", road, "", turn)), 0);
  assert.equal(roadCrossings(sample(main + " cycleway=track", road, "", turn)), 0);
});
it("retains and charges mapped rail and tram crossings without charging the same point as a road crossing", () => {
  const plain = sample(path);
  for (const railway of ["level_crossing", "crossing", "tram_level_crossing", "tram_crossing"]) {
    const crossing = sample(path, path, `railway=${railway} highway=crossing estimated_crossing_class=6`);
    assert.equal(crossing.crossingNodes?.[0].tags.railway, railway);
    assert.equal(railCrossings(crossing), 1);
    assert.equal(roadCrossings(crossing), 0);
    assert.equal(routeDiscomfort(crossing) - routeDiscomfort(plain), 120);
    assert.equal(routeStress(crossing) - routeStress(plain), 120);
  }
  for (const grade of ["bridge=yes", "tunnel=yes"]) {
    assert.equal(railCrossings(sample(path, path, `railway=level_crossing ${grade}`)), 0);
    assert.equal(railCrossings(sample(path, `${path} ${grade}`, "railway=level_crossing")), 0);
  }
  assert.equal(railCrossings(sample(path, path, "railway=level_crossing bridge=no tunnel=no")), 1);
});
it("deduplicates a rail crossing across crossing-way sections and node records while retaining repeated traversals", () => {
  const crossingWay = path + " cycleway=crossing";
  const route = sample(crossingWay, crossingWay, "railway=level_crossing highway=crossing");
  const split = { ...route, sections: route.sections.flatMap(s => {
    const middle = (s.startM + s.endM) / 2;
    return [{ ...s, endM: middle }, { ...s, startM: middle }];
  }), crossingNodes: [...route.crossingNodes!, ...route.crossingNodes!] };
  assert.equal(roadCrossings(split), 0);
  assert.equal(railCrossings(split), 1);
  assert.equal(routeDiscomfort(split), routeDiscomfort(route));
  const acrossTwoTracks = { ...route, crossingNodes: [
    { distanceM: 90, tags: { railway: "crossing" } }, { distanceM: 130, tags: { railway: "crossing" } },
  ] };
  assert.equal(railCrossings(acrossTwoTracks), 1, "One explicitly mapped crossing-way run remains one traversal");
  const repeated = { ...sample(path), crossingNodes: [
    { distanceM: 70, tags: { railway: "crossing" } }, { distanceM: 150, tags: { railway: "crossing" } },
  ] };
  assert.equal(railCrossings(repeated), 2, "Distinct traversals must not be merged by location or tag equality");
  assert.equal(routeDiscomfort(repeated), 240);
  const duplicateKinds = { ...sample(path), crossingNodes: [
    { distanceM: 111, tags: { highway: "crossing" } }, { distanceM: 111, tags: { railway: "crossing" } },
  ] };
  assert.equal(roadCrossings(duplicateKinds), 0);
  assert.equal(railCrossings(duplicateKinds), 1);
});
it("keeps unclassified railway evidence visible without inventing a road or rail crossing", () => {
  for (const railway of ["unknown", "station", "tram_stop"]) {
    const route = sample(path, path, `railway=${railway} highway=crossing estimated_crossing_class=6`);
    assert.equal(roadCrossings(route), 0);
    assert.equal(railCrossings(route), 0);
    assert.equal(unclassifiedCrossings(route), 0);
    assert.equal(routeDiscomfort(route), routeDiscomfort(sample(path)));
    assert.equal(stressEvidence(route).unknownRailNodes, Number(railway === "unknown"));
  }
  const ambiguous = sample(path + " cycleway=crossing", path + " cycleway=crossing", "railway=unknown");
  assert.equal(roadCrossings(ambiguous), 0);
  assert.equal(railCrossings(ambiguous), 0);
  assert.equal(unclassifiedCrossings(ambiguous), 1);
  assert.equal(stressEvidence(ambiguous).unknownRailNodes, 1);
});
it("limits unresolved rail eligibility to interior at-grade encounters while retaining raw endpoint and overpass tags", () => {
  const interior = sample(path, path, "railway=unknown");
  assert.equal(stressEvidence(interior).unknownRailNodes, 1);
  const endpoints = { ...interior, crossingNodes: [
    { distanceM: 0, tags: { railway: "unknown" } },
    { distanceM: interior.distanceKm * 1000, tags: { railway: "unknown" } },
  ] };
  const excluded = [endpoints,
    sample(path, path, "railway=unknown bridge=yes"),
    sample(path, path, "railway=unknown tunnel=yes"),
    sample(path + " bridge=yes", path, "railway=unknown"),
    sample(path, path + " tunnel=yes", "railway=unknown")];
  const busier = sample(road, road, "", [], 130);
  for (const route of excluded) {
    const rawCount = route.crossingNodes!.length;
    assert.ok(rawCount > 0);
    assert.equal(stressEvidence(route).unknownRailNodes, 0);
    assert.equal(route.crossingNodes!.length, rawCount);
    const selected = chooseCyclingRoute([busier, route], "lower-stress")!;
    assert.equal(selected.ridingSeconds, route.ridingSeconds);
    assert.doesNotMatch(selected.preferenceNote!, /Rail crossing information is incomplete/);
  }
});
it("does not erase a mapped crossing burden when its road or rail classification becomes unknown", () => {
  const way = path + " cycleway=crossing";
  const roadCrossing = sample(way), railCrossing = sample(way, way, "railway=level_crossing");
  const unresolved = sample(way, way, "railway=unknown");
  assert.equal(roadCrossings(roadCrossing), 1);
  assert.equal(railCrossings(railCrossing), 1);
  assert.equal(unclassifiedCrossings(unresolved), 1);
  assert.equal(roadCrossings(unresolved) + railCrossings(unresolved), 0);
  for (const score of [routeStress, routeDiscomfort]) {
    for (const rain of [false, true]) {
      assert.equal(score(unresolved, rain), score(roadCrossing, rain));
      assert.equal(score(unresolved, rain), score(railCrossing, rain));
      assert.equal(score(unresolved, rain) - score(sample(path), rain), 120);
    }
  }
  for (const kind of ["unknown", "level_crossing"]) {
    const separated = sample(way, way, `railway=${kind} bridge=yes`);
    assert.equal(unclassifiedCrossings(separated), 0, "A grade-separated encounter must not be restored as an unresolved crossing");
  }
});
it("charges exposed embedded rails by length, including bridges, but not rails on the adjacent carriageway", () => {
  const plain = sample(road + " maxspeed=30");
  for (const value of ["tram", "rail", "yes"]) {
    const rails = sample(road + ` maxspeed=30 embedded_rails=${value}`);
    assert.equal(embeddedRailMetres(rails), 222);
    assert.ok(Math.abs(routeStress(rails) - routeStress(plain) - 444) < 1e-8);
    assert.ok(Math.abs(routeDiscomfort(rails) - routeDiscomfort(plain) - 444) < 1e-8);
    const split = { ...rails, sections: rails.sections.flatMap(s => {
      const middle = (s.startM + s.endM) / 2;
      return [{ ...s, endM: middle }, { ...s, startM: middle }];
    }) };
    assert.equal(embeddedRailMetres(split), embeddedRailMetres(rails));
    assert.ok(Math.abs(routeDiscomfort(split) - routeDiscomfort(rails)) < 1e-8);
  }
  for (const facility of ["cycleway=track", "cycleway:right=track", "cycleway:left=track reversedirection=yes"]) {
    const protectedRoute = sample(road + ` ${facility}`);
    const rails = sample(road + ` ${facility} embedded_rails=tram`);
    assert.equal(embeddedRailMetres(rails), 0);
    assert.equal(routeDiscomfort(rails), routeDiscomfort(protectedRoute));
  }
  for (const extra of ["cycleway=lane", "cycleway=separate", "cycleway:left=track", "bridge=yes"]) {
    assert.equal(embeddedRailMetres(sample(road + ` ${extra} embedded_rails=tram`)), 222);
  }
  assert.equal(embeddedRailMetres(sample(path + " embedded_rails=tram")), 222, "Rails on the actual mapped cycleway remain exposed");
  assert.equal(embeddedRailMetres(sample(road + " embedded_rails=no")), 0);
});
it("enforces one fastest-based allowance to the second, with no floor and a two-hour ceiling", () => {
  assert.deepEqual([0, 10, 20, 100, 240, 600].map(cyclingDetourMinutes), [0, 2.5, 5, 25, 60, 120]);
  for (const [baseline, boundary] of [[60, 75], [600, 750], [14400, 18000], [36000, 43200]]) {
    const fast = sample(road, road, "", [[1, 2]], baseline);
    const inside = sample(path, path, "", [], boundary);
    const outside = sample(path, path, "", [], boundary + 1);
    for (const pref of ["simplest", "lower-stress"] as const) {
      assert.equal(chooseCyclingRoute([fast, inside], pref)?.ridingSeconds, boundary);
      assert.equal(chooseCyclingRoute([fast, outside], pref)?.ridingSeconds, baseline);
      assert.equal(chooseCyclingRoute([fast, outside], pref, { ...DEFAULT_HILLS, mode: "gentler", extraMinutes: 60 })?.ridingSeconds, baseline);
    }
    assert.equal(chooseCyclingRoute([fast, { ...inside, turnCount: 1 }], "simplest")?.ridingSeconds, baseline);
  }
});
it("falls back to elapsed time when both paths lack traffic evidence and avoids presenting missing evidence as a quiet route", () => {
  const slow = sample("", "", "", [], 127), fast = sample("", "", "", [], 120);
  assert.equal(chooseCyclingRoute([slow, fast], "lower-stress")?.ridingSeconds, 120);
  assert.equal(chooseCyclingRoute([fast, sample(road, road, "", [], 127)], "lower-stress")?.ridingSeconds, 127);
});
it("prefers verified rail evidence for lower-stress selection and discloses an all-unverified fallback", () => {
  const unresolved = sample(path, path, "railway=unknown", [], 120);
  const verified = sample(road, road, "", [], 130);
  const slowerUnresolved = sample(path, path, "railway=unknown", [], 140);
  assert.ok(routeDiscomfort(unresolved) < routeDiscomfort(verified), "Keep the raw scalar finite for analysis");
  for (const context of ["standalone", "journey"] as const) {
    const selected = chooseCyclingRoute([unresolved, verified], "lower-stress", DEFAULT_HILLS, false, false, context)!;
    assert.equal(selected.ridingSeconds, verified.ridingSeconds);
    const fallback = chooseCyclingRoute([slowerUnresolved, unresolved], "lower-stress", DEFAULT_HILLS, false, false, context)!;
    assert.equal(fallback.ridingSeconds, unresolved.ridingSeconds);
    assert.match(fallback.preferenceNote!, /Rail crossing information is incomplete; lower-stress choice could not be verified/);
    assert.equal(chooseCyclingRoute([unresolved, verified], "fastest", DEFAULT_HILLS, false, false, context)!.ridingSeconds, unresolved.ridingSeconds);
  }
});
it("retains mapped crossing evidence from the recorded ETH Zürich–Stadelhofen ride", () => {
  const data = JSON.parse(readFileSync(new URL("./fixtures/eth-stadelhofen-2026-10-07/current-primary.json", import.meta.url), "utf8"));
  const r = parseCyclingRoute(data, { lat: 47.376427, lon: 8.548112 }, { lat: 47.36661115, lon: 8.54848502 });
  const marked = r.crossingNodes!.filter(n => n.tags.highway === "crossing");
  assert.ok(marked.length > 0);
  assert.equal(new Set(marked.map(n => n.distanceM)).size, marked.length);
  assert.ok(roadCrossings(r) < marked.length);
});
it("uses railway nodes and embedded tram rails already present in recorded Swiss BRouter responses", () => {
  const renens = JSON.parse(readFileSync(new URL("./fixtures/renens-epfl-cycling-2026-09-20.json", import.meta.url), "utf8"));
  const crossing = parseCyclingRoute(renens.data, renens.from, renens.to);
  assert.equal(railCrossings(crossing), 1);
  const withoutRailNode = { ...crossing, crossingNodes: crossing.crossingNodes!.filter(n => !n.tags.railway) };
  assert.ok(Math.abs(routeDiscomfort(crossing) - routeDiscomfort(withoutRailNode) - 120) < 1e-8);
  const zurich = JSON.parse(readFileSync(new URL("./fixtures/eth-stadelhofen-2026-10-07/current-alternative.json", import.meta.url), "utf8"));
  const rails = parseCyclingRoute(zurich, { lat: 47.376427, lon: 8.548112 }, { lat: 47.36661115, lon: 8.54848502 });
  assert.ok(embeddedRailMetres(rails) > 0);
  assert.equal(stressEvidence(rails).unknownRailNodes, 2);
  const withoutEmbeddedRails = { ...rails, sections: rails.sections.map(s => ({ ...s, tags: { ...s.tags, embedded_rails: "no" } })) };
  assert.ok(routeDiscomfort(rails) > routeDiscomfort(withoutEmbeddedRails));
  assert.equal(embeddedRailMetres(withoutEmbeddedRails), 0);
});

it("uses a nonnegative per-section discomfort threshold so adding quiet metres never dilutes a busy section", () => {
  assert.equal(COMFORT_THRESHOLD, .45);
  const busy = sample(road + " maxspeed=50"), quiet = sample(path);
  assert.equal(routeDiscomfort(quiet), 0);
  assert.ok(routeDiscomfort(busy) > 0);
  const extension = { ...busy, distanceKm: busy.distanceKm + quiet.distanceKm,
    sections: [...busy.sections, ...quiet.sections.map(s => ({ ...s, startM: s.startM + busy.distanceKm * 1000, endM: s.endM + busy.distanceKm * 1000 }))] };
  assert.equal(routeDiscomfort(extension), routeDiscomfort(busy));
  assert.ok(routeStress(extension) > routeStress(busy));
  const split = { ...busy, sections: busy.sections.flatMap(s => {
    const middle = (s.startM + s.endM) / 2;
    return [{ ...s, endM: middle }, { ...s, startM: middle }];
  }) };
  assert.ok(Math.abs(routeDiscomfort(split) - routeDiscomfort(busy)) < 1e-8);
});

it("does not reward a missing road speed and retains the amount of missing evidence", () => {
  const unknown = sample(road), high = sample(road + " maxspeed=80");
  assert.equal(routeDiscomfort(unknown), routeDiscomfort(high));
  assert.ok(stressEvidence(unknown).missingSpeedM > 200);
  assert.equal(stressEvidence(high).missingSpeedM, 0);
  assert.equal(stressEvidence(sample(path)).missingSpeedM, 0, "Motor-excluded paths do not need a motor speed limit");
});

it("rain mode distinguishes soft/rough and unknown ground without treating all gravel as mud", () => {
  const soft = sample("highway=path bicycle=yes motor_vehicle=no surface=ground smoothness=good estimated_forest_class=5");
  const firm = sample("highway=path bicycle=yes motor_vehicle=no surface=compacted smoothness=good estimated_forest_class=5");
  const gravel = sample("highway=path bicycle=yes motor_vehicle=no surface=gravel smoothness=good");
  const rough = sample("highway=path bicycle=yes motor_vehicle=no surface=gravel smoothness=bad");
  assert.ok(rainExposure(soft).susceptible > 200);
  assert.equal(rainExposure(firm).susceptible, 0);
  assert.equal(rainExposure(gravel).susceptible, 0);
  assert.ok(rainExposure(rough).susceptible > 200);
  assert.ok(rainExposure(sample("highway=cycleway")).unknown > 200);
  assert.ok(routeStress(soft, true) > routeStress(soft, false), "Soft forest paths lose the dry-weather nature bonus");
  assert.equal(routeStress(firm, true), routeStress(firm, false));
  const rainChoice = chooseCyclingRoute([soft, { ...firm, minutes: soft.minutes + .25 }], "fastest", DEFAULT_HILLS, false, true)!;
  assert.equal(rainExposure(rainChoice).susceptible, 0);
});

it("secondary hill and rain preferences cannot buy additional turns", () => {
  const primary = { ...sample("highway=cycleway surface=ground"), turnCount: 0, ascentM: 100,
    elevationCoverage: 1, elevation: [{ ...from, distanceM: 0, elevationM: 0 }, { ...to, distanceM: 222, elevationM: 100 }] };
  const secondary = { ...sample(path), turnCount: 1, ascentM: 0, elevationCoverage: 1,
    elevation: [{ ...from, distanceM: 0, elevationM: 0 }, { ...to, distanceM: 222, elevationM: 0 }] };
  assert.equal(chooseCyclingRoute([primary, secondary], "simplest", { ...DEFAULT_HILLS, mode: "gentler" }, false, true)!.turnCount, 0);
});
