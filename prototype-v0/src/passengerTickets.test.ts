import assert from "node:assert/strict";
import { it } from "node:test";
import { DEFAULT_FARE_PROFILE, fareSummary, fareCardSummary, type FareProfile } from "./fares.ts";
import { comparePassengerTickets, passengerDayPassCoverage } from "./passengerTickets.ts";
import { knownPrice, unknownPrice } from "./priced.ts";
import type { FareOffer, OnlineFare } from "./onlineFare.ts";
import type { TransitLeg } from "./routing.ts";

const train = (patch: Partial<TransitLeg> = {}): TransitLeg => {
  const leg: TransitLeg = { mode: "transit", from: "Zürich HB", to: "Bern",
  fromId: "8503000", toId: "8507000", departure: new Date("2026-11-19T08:00:00Z"), arrival: new Date("2026-11-19T09:00:00Z"),
  operator: "SBB", category: "IC", service: "IC1", serviceName: null, direction: null, departurePlatform: null, arrivalPlatform: null, ...patch };
  if (!("ojp" in patch) && leg.departure && leg.arrival) leg.ojp = { journeyRef: `fixture:${leg.service}:${leg.departure.toISOString()}`,
    operatingDay: leg.departure.toISOString().slice(0, 10), fromRef: leg.fromId!, toRef: leg.toId!, fromOrder: 1, toOrder: 2,
    departure: leg.departure.toISOString(), arrival: leg.arrival.toISOString(), bikeFiltered: false, attributes: [] };
  return leg;
};
const halfFare: FareProfile = { ...DEFAULT_FARE_PROFILE, passenger: "half-fare" };
const scope = { fromLegId: "1", toLegId: "3" };
function offer(chf: number, profile: FareProfile, supersaver = false): FareOffer {
  return { chf, product: supersaver ? "Supersaver ticket" : "Standard ticket", productId: supersaver ? "84004" : "125",
    flexibility: supersaver ? "train-bound" : "flexible", availability: supersaver ? "capacity-limited" : "unknown",
    currency: "CHF", travelClass: profile.travelClass ?? "second", requiredCards: profile.passenger === "half-fare" ? ["HTA"] : [],
    conditionsVerified: true, scope, conditions: supersaver ? ["Valid on the selected connection only."] : [] };
}
function quote(legs: TransitLeg[], profile = DEFAULT_FARE_PROFILE, amount = 100, cheaper?: number): OnlineFare {
  return { status: "quoted", checked: "2026-11-18T12:00:00Z", environment: "test", passenger: offer(amount, profile), bicycle: null,
    traveller: { age: profile.age ?? 30, travelClass: profile.travelClass ?? "second", passenger: profile.passenger },
    segments: legs.filter(l => l.mode === "transit").map(l => ({ from: l.fromId!, to: l.toId!, departure: l.departure!.toISOString(), arrival: l.arrival!.toISOString(),
      ...(l.ojp?.journeyRef ? { journeyRef: l.ojp.journeyRef } : {}) })),
    passengerAlternatives: cheaper === undefined ? [] : [offer(cheaper, profile, true)] };
}

it("replaces a more expensive Half Fare baseline with a reviewed passenger day pass and keeps the raw estimate", () => {
  const legs = [train()], online = quote(legs, halfFare);
  const fare = fareSummary(legs, halfFare, online, false);
  assert.equal(fare.passengerChf, 78); assert.equal(fare.totalChf, 78);
  assert.equal(fare.online?.passenger?.chf, 100);
  assert.equal(fare.passengerComparison.baseline.known && fare.passengerComparison.baseline.offer.chf, 100);
  assert.equal(fare.passengerComparison.savingChf, 22);
  assert.equal(fare.passengerEstimated, false); assert.equal(fare.estimated, false);
  assert.match(fareCardSummary(legs, halfFare, online, false).price, /^CHF 78.00 additional cost$/);
  assert.equal(fare.passengerPrice.known && fare.passengerPrice.offer.provenance.environment, "production");
  assert.equal(fare.totalPrice.known && fare.totalPrice.offer.provenance.source.url, "https://www.sbb.ch/en/offers/day-pass-for-the-half-fare-travelcard");
  assert.equal(fare.flexibleTotalPrice.known && fare.flexibleTotalPrice.offer.provenance.source.url, "https://www.sbb.ch/en/offers/day-pass-for-the-half-fare-travelcard");
  assert.equal(fare.passengerPrice.known && fare.passengerPrice.offer.provenance.source.validThrough, undefined, "The internal review boundary is not a publisher expiry");
  assert.ok(fare.passengerPrice.known && fare.passengerPrice.offer.conditions.some(c => /refund/i.test(c)));
});

it("compares all three fixed passenger products using age and requested class without halving their prices", () => {
  for (const [age, passenger, travelClass, expected] of [
    [30, "half-fare", "second", 78], [30, "half-fare", "first", 128],
    [6, "full", "second", 19], [15, "half-fare", "first", 33],
    [16, "full", "second", 80], [24, "full", "first", 120],
    [24, "half-fare", "first", 120], [25, "full", "second", 200],
  ] as const) {
    const profile: FareProfile = { ...DEFAULT_FARE_PROFILE, age, passenger, travelClass }, legs = [train()];
    const fare = fareSummary(legs, profile, quote(legs, profile, 200), false);
    assert.equal(fare.passengerChf, expected, `${age}/${passenger}/${travelClass}`);
    if (age === 24 && passenger === "half-fare") assert.deepEqual(fare.passengerComparison.cheaperAlternatives.map(p => p.offer.chf), [120, 128]);
  }
});

it("only improves a known baseline strictly and preserves missing prices and free entitlements", () => {
  const legs = [train()];
  for (const amount of [0, 40, 78]) {
    const online = quote(legs, halfFare, amount), fare = fareSummary(legs, halfFare, online, false);
    assert.equal(fare.passengerChf, amount); assert.deepEqual(fare.passengerComparison.cheaperAlternatives, []);
    assert.equal(fare.passengerComparison.savingChf, null);
  }
  const unknown = fareSummary(legs, halfFare, undefined, false);
  assert.equal(unknown.passengerChf, null); assert.equal(unknown.totalChf, null);
  assert.deepEqual(unknown.passengerComparison.cheaperAlternatives, []);
  const ga: FareProfile = { ...DEFAULT_FARE_PROFILE, passenger: "ga" };
  assert.equal(fareSummary(legs, ga, quote(legs, ga, 200, 10), false).passengerChf, 0);
  const child: FareProfile = { ...DEFAULT_FARE_PROFILE, age: 10, childCard: "junior", accompaniedBy16Plus: true, qualifyingCompanion: true };
  const free = fareSummary(legs, child, quote(legs, child, 100), false);
  assert.equal(free.passengerChf, 0); assert.deepEqual(free.passengerComparison.cheaperAlternatives, []);
  assert.equal(comparePassengerTickets(legs, halfFare, unknownPrice("No baseline"), quote(legs, halfFare, 100, 30)).selected.known, false);
});

it("retains expired entitlement uncertainty and preserves standard per-person baselines for deferred discounts", () => {
  const expired = { ...halfFare, passValidThrough: "2026-11-18" }, legs = [train()];
  assert.equal(fareSummary(legs, expired, quote(legs, expired), false).passengerChf, null);
  for (const profile of [
    { ...halfFare, organizedGroup: true },
    { ...halfFare, otherPass: { name: "Regional pass", operator: "Unknown", coverage: "Unknown", validThrough: "" } },
  ]) {
    const fare = fareSummary(legs, profile, quote(legs, profile), false);
    assert.equal(fare.passengerChf, 100); assert.equal(fare.passengerComparison.savingChf, null);
    assert.ok(fare.passengerPrice.known && fare.passengerPrice.offer.conditions.some(c => /not compared|not included/.test(c)));
    assert.equal(fareSummary(legs, profile, undefined, false).passengerChf, null, "Deferred support does not create a missing baseline");
  }
});

it("uses passenger coverage independently of bicycle restrictions and rejects unknown, foreign and replacement coverage", () => {
  const denied = train();
  denied.bicycleEvidence = { permission: "prohibited", fromId: denied.fromId!, toId: denied.toId!, departure: denied.departure!.toISOString(),
    operator: "SBB", service: "IC1", conditions: [], source: { title: "Dated prohibition", url: "https://example.test", checked: "2026-11-18" } };
  const fare = fareSummary([denied], halfFare, quote([denied], halfFare));
  assert.equal(fare.prohibited, true); assert.equal(fare.passengerChf, 78); assert.equal(fare.totalChf, null);
  assert.match(fareCardSummary([denied], halfFare, quote([denied], halfFare)).price, /^Passenger · CHF 78.00/);
  for (const bad of [train({ operator: "PAG", category: "B", service: "B1" }), train({ operator: "Unknown" }),
    train({ toId: "8014295" }), train({ category: "EV", service: "Replacement bus" }), train({ arrival: null })]) {
    assert.equal(passengerDayPassCoverage([bad]), false);
    if (bad.arrival) assert.equal(fareSummary([bad], halfFare, quote([bad], halfFare), false).passengerChf, 100);
  }
  const second = train({ fromId: "8507000", toId: "8509000", departure: new Date("2026-11-19T09:10:00Z"), arrival: new Date("2026-11-19T10:00:00Z"), operator: "Unknown" });
  const legs = [train(), second];
  assert.equal(fareSummary(legs, halfFare, quote(legs, halfFare), false).passengerChf, 100, "A pass must cover every transit leg");
});

it("enforces the Swiss 05:00 cutoff, pass dates and the separate network review boundary", () => {
  const night = train({ departure: new Date("2026-11-19T22:00:00Z"), arrival: new Date("2026-11-20T03:59:00Z") });
  assert.equal(fareSummary([night], halfFare, quote([night], halfFare), false).passengerChf, 78);
  for (const arrival of ["2026-11-20T04:00:00Z", "2026-11-21T03:00:00Z"]) {
    const leg = { ...night, arrival: new Date(arrival) };
    assert.equal(fareSummary([leg], halfFare, quote([leg], halfFare), false).passengerChf, 100);
  }
  const expires = { ...halfFare, passValidThrough: "2026-11-19" };
  assert.equal(fareSummary([night], expires, quote([night], expires), false).passengerChf, null);
  for (const day of ["2026-11-17", "2026-12-13", "2027-01-01"]) {
    const leg = train({ departure: new Date(day + "T08:00:00Z"), arrival: new Date(day + "T09:00:00Z") });
    const fare = fareSummary([leg], halfFare, quote([leg], halfFare), false);
    assert.equal(fare.passengerChf, 100); assert.equal(fare.passengerComparison.savingChf, null);
  }
});

it("selects a cheaper connection-bound quote while preserving a flexible baseline for ranking", () => {
  const legs = [train()], online = quote(legs, DEFAULT_FARE_PROFILE, 100, 31.5);
  const fare = fareSummary(legs, DEFAULT_FARE_PROFILE, online, false);
  assert.equal(fare.passengerChf, 31.5); assert.equal(fare.passengerComparison.savingChf, 68.5);
  assert.equal(fare.estimated, true); assert.equal(fare.passengerPrice.known && fare.passengerPrice.offer.flexibility, "train-bound");
  assert.equal(fare.flexibleTotalPrice.known && fare.flexibleTotalPrice.offer.chf, 100);
  assert.ok(fare.passengerPrice.known && fare.passengerPrice.offer.conditions.includes("Valid on the selected connection only."));
  assert.equal(online.passenger!.chf, 100, "Comparison does not overwrite the raw response");
  const half = fareSummary(legs, halfFare, quote(legs, halfFare, 100, 30), false);
  assert.equal(half.passengerChf, 30); assert.equal(half.flexibleTotalPrice.known && half.flexibleTotalPrice.offer.chf, 78);
  assert.deepEqual(half.passengerComparison.cheaperAlternatives.map(p => p.offer.chf), [30, 78]);
});

it("does not discount an API-adjusted child or Half Fare quote again", () => {
  for (const profile of [halfFare, { ...DEFAULT_FARE_PROFILE, age: 12 }]) {
    const legs = [train()], fare = fareSummary(legs, profile, quote(legs, profile, 14, 9), false);
    assert.equal(fare.passengerChf, 9); assert.equal(fare.passengerComparison.savingChf, 5);
  }
});

it("requires exact service references for new train-bound savings but retains flexible and legacy baseline quotes", () => {
  const legs = [train({ ojp: undefined })], online = quote(legs, DEFAULT_FARE_PROFILE, 100, 30);
  const rejected = fareSummary(legs, DEFAULT_FARE_PROFILE, online, false);
  assert.equal(rejected.passengerChf, 100); assert.deepEqual(rejected.passengerComparison.cheaperAlternatives, []);
  online.passengerAlternatives![0] = offer(60, DEFAULT_FARE_PROFILE);
  assert.equal(fareSummary(legs, DEFAULT_FARE_PROFILE, online, false).passengerChf, 60, "Flexible offers do not require a specific train");
  online.passenger = offer(40, DEFAULT_FARE_PROFILE, true); online.passengerAlternatives = [];
  const legacy = fareSummary(legs, DEFAULT_FARE_PROFILE, online, false);
  assert.equal(legacy.passengerChf, 40); assert.equal(legacy.passengerPrice.known && legacy.passengerPrice.offer.flexibility, "train-bound");
  const partial = [train(), train({ fromId: "8507000", toId: "8509000", departure: new Date("2026-11-19T09:10:00Z"), arrival: new Date("2026-11-19T10:00:00Z"), ojp: undefined })];
  assert.equal(fareSummary(partial, DEFAULT_FARE_PROFILE, quote(partial, DEFAULT_FARE_PROFILE, 100, 30), false).passengerChf, 100);
});

it("rejects mismatched and unverified API alternatives without changing the same profile's baseline", () => {
  const legs = [train()];
  const changes: ((q: OnlineFare) => void)[] = [
    q => { q.segments = undefined; },
    q => { q.passengerAlternatives![0].currency = undefined; },
    q => { q.passengerAlternatives![0].conditionsVerified = false; },
    q => { q.passengerAlternatives![0].travelClass = "first"; },
    q => { q.passengerAlternatives![0].requiredCards = ["HTA"]; },
    q => { q.passengerAlternatives![0].scope = { fromLegId: "1", toLegId: "2" }; },
    q => { q.passengerAlternatives![0].flexibility = "unknown"; },
    q => { q.passengerAlternatives![0].chf = 100; },
    q => { q.passengerAlternatives![0].chf = -1; },
  ];
  for (const change of changes) {
    const q = quote(legs, DEFAULT_FARE_PROFILE, 100, 30); change(q);
    const result = fareSummary(legs, DEFAULT_FARE_PROFILE, q, false);
    assert.equal(result.passengerChf, 100); assert.deepEqual(result.passengerComparison.cheaperAlternatives, []);
  }
  const different = quote(legs, { ...DEFAULT_FARE_PROFILE, age: 12 }, 100, 5);
  assert.equal(fareSummary(legs, DEFAULT_FARE_PROFILE, different, false).passengerChf, null);
  for (const mismatch of ["departure", "to"] as const) {
    const q = quote(legs, halfFare, 100, 30);
    if (mismatch === "departure") q.segments![0].departure = "2026-11-19T08:01:00Z";
    else q.segments![0].to = "8509000";
    const stale = fareSummary(legs, halfFare, q, false);
    assert.equal(stale.passengerChf, null); assert.deepEqual(stale.passengerComparison.cheaperAlternatives, []);
    assert.equal(stale.passengerComparison.savingChf, null, "A stale baseline must not manufacture a day-pass saving");
  }
  const source = { title: "Known baseline", url: "https://example.test", checked: "2026-11-18" };
  assert.equal(comparePassengerTickets(legs, DEFAULT_FARE_PROFILE, knownPrice(20, "Baseline", source), quote(legs, DEFAULT_FARE_PROFILE, 100, 30)).cheaperAlternatives.length, 0);
});

it("keeps bicycle and reservation amounts separate and derives the estimate label from selected components", () => {
  const legs = [train()], online = quote(legs, halfFare);
  online.bicycle = { chf: 5, product: "Bicycle route ticket", productId: "125", flexibility: "flexible" };
  const fare = fareSummary(legs, halfFare, online);
  assert.equal(fare.passengerChf, 78); assert.equal(fare.bikeChf, 5); assert.equal(fare.reservationChf, 0); assert.equal(fare.totalChf, 83);
  assert.equal(fare.passengerEstimated, false); assert.equal(fare.estimated, true, "The selected bicycle quote is still estimated");
  online.bicycle.chf = 30;
  const capped = fareSummary(legs, halfFare, online);
  assert.equal(capped.bikeChf, 15); assert.equal(capped.totalChf, 93); assert.equal(capped.estimated, false);
});

it("retains the selected Supersaver restrictions on cards with prohibited or unpriced bicycle travel", () => {
  const denied = train();
  denied.bicycleEvidence = { permission: "prohibited", fromId: denied.fromId!, toId: denied.toId!, departure: denied.departure!.toISOString(),
    operator: "SBB", service: "IC1", conditions: [], source: { title: "Dated prohibition", url: "https://example.test", checked: "2026-11-18" } };
  const deniedCard = fareCardSummary([denied], DEFAULT_FARE_PROFILE, quote([denied], DEFAULT_FARE_PROFILE, 100, 30));
  assert.match(deniedCard.price, /Passenger · CHF 30.00 estimated/);
  assert.match(deniedCard.detail, /Only on the quoted train/); assert.match(deniedCard.detail, /limited availability/);
  assert.match(deniedCard.detail, /OJP test fare estimate/);
  const unknown = train({ operator: "Unknown" }), unknownCard = fareCardSummary([unknown], DEFAULT_FARE_PROFILE, quote([unknown], DEFAULT_FARE_PROFILE, 100, 30));
  assert.equal(unknownCard.price, "Total needs a fare quote"); assert.match(unknownCard.detail, /Passenger: CHF 30.00 estimated/);
  assert.match(unknownCard.detail, /Only on the quoted train/); assert.match(unknownCard.detail, /limited availability/);
  assert.match(unknownCard.detail, /OJP test fare estimate/);
});
