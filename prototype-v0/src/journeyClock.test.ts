import assert from "node:assert/strict";
import { it } from "node:test";
import { journeyClock, prefixOriginClock } from "./journeyClock.ts";
import { requiredVisitLeg } from "./requiredVisits.ts";
import { DEFAULT_OPTIONS, objectiveComparison } from "./model.ts";
import type { Journey, Station, TransitLeg } from "./routing.ts";

const at = (minutes: number) => new Date(Date.UTC(2026, 10, 19, 7, minutes));
const station = (id: string, bikeMinutes = 0, walkMinutes = 0): Station => ({
  id, name: id, lat: 47, lon: 8, distanceKm: 0, bikeMinutes, walkMinutes,
});
function journey(id: string, bikeMinutes: number, walkMinutes: number, departure = 20): Journey {
  const leg: TransitLeg = { mode: "transit", from: "A", to: "B", fromId: "A", toId: "B",
    departure: at(departure), arrival: at(50), departurePlatform: null, arrivalPlatform: null,
    service: id, serviceName: null, direction: null };
  return { id, startTime: at(0), originStation: station("A", bikeMinutes, walkMinutes), destinationStation: station("B"),
    departure: leg.departure!, arrival: leg.arrival!, trainMinutes: 50 - departure,
    waitMinutes: departure - bikeMinutes - walkMinutes, totalMinutes: 50, changes: 0,
    services: [id], transitLegs: [leg] };
}

it("preserves endpoint walking and bicycle handling time when moving origin waiting home", () => {
  for (const [bike, walk] of [[0, 10], [5, 5]]) {
    const original = journey(`access-${bike}-${walk}`, bike, walk);
    const clock = journeyClock(original, 3);
    assert.equal(+clock.departure, +at(7));
    assert.equal(clock.journeyMinutes, 43);
    assert.equal(+clock.departure + (bike + walk + 3) * 60_000, +original.transitLegs[0].departure!);
    assert.equal(+journeyClock(clock.journey, 3).departure, +clock.departure, "Canonical retiming is idempotent");
    const comparison = objectiveComparison([original], DEFAULT_OPTIONS);
    assert.equal(comparison.allowance, 10.75, "The shared allowance includes every minute of actual access");
    assert.equal(+original.startTime, +at(0), "The original journey remains unchanged");
  }
});

it("ranks arrive-by departures using the full walking access duration", () => {
  const walkToLaterTrain = journey("walk-to-later-train", 0, 10, 20);
  const alreadyAtEarlierTrain = journey("already-at-earlier-train", 0, 0, 12);
  const comparison = objectiveComparison([walkToLaterTrain, alreadyAtEarlierTrain], {
    ...DEFAULT_OPTIONS, arriveBy: at(50).toISOString(), objectives: ["fastest"],
  });
  assert.equal(comparison.fastest.id, alreadyAtEarlierTrain.id);
  assert.equal(+comparison.clocks.get(alreadyAtEarlierTrain)!.departure, +at(9));
  assert.equal(comparison.extraTime(walkToLaterTrain), 2);
  assert.equal(comparison.allowance, 10.25);
});

it("keeps unanchored visit timing distinct when opening hours permit different later origin shifts", () => {
  const visit = { id: "shop", name: "Shop", category: "food" as const, lat: 47, lon: 8,
    minutes: 1, openingHours: "Th 08:00-08:10" };
  const place = { label: visit.name, lat: visit.lat, lon: visit.lon, visit };
  const train = journey("train", 0, 0, 15).transitLegs[0];
  const cycling = (from: number, to: number): TransitLeg => ({ ...train, mode: "bike", service: "Cycle",
    departure: at(from), arrival: at(to), fromId: "path-start", toId: "path-end" });
  const lateVisit = [cycling(0, 7), requiredVisitLeg(place, +at(7))!, cycling(8, 9)];
  const earlyVisit = [cycling(0, 1), requiredVisitLeg(place, +at(1))!, cycling(2, 9)];
  const prefix = (legs: TransitLeg[]) => prefixOriginClock({ startedAt: +at(0), time: +at(9), legs });
  assert.ok(lateVisit[1] && earlyVisit[1]);
  assert.notEqual(prefix(lateVisit).context, prefix(earlyVisit).context,
    "Same current arrival and active time do not erase when a constrained visit occurred");
  const anchored = (legs: TransitLeg[]) => prefixOriginClock({ startedAt: +at(0), time: +at(50), legs: [...legs, train] });
  assert.equal(anchored(lateVisit).departure, +at(0), "The full shift would move the late visit past closing");
  assert.equal(anchored(earlyVisit).departure, +at(3), "The same shift keeps the early visit open");
  assert.equal(anchored(earlyVisit).context, anchored(lateVisit).context, "After anchoring the actual departure becomes a comparable resource");
  assert.equal(+earlyVisit[1].departure!, +at(1), "Prefix inspection never edits the required visit");
});
