import assert from "node:assert/strict";
import { it } from "node:test";
import { DEFAULT_FARE_PROFILE, fareSummary, fareCardSummary, fareRows } from "./fares.ts";
import { fareQuery, type OnlineFare } from "./onlineFare.ts";
import type { TransitLeg } from "./routing.ts";

const leg: TransitLeg = { mode: "transit", from: "City A", to: "City B", fromId: "8587346", toId: "8591388",
  departure: new Date("2026-10-08T08:00:00Z"), arrival: new Date("2026-10-08T08:10:00Z"), service: "T4", category: "T", operator: "Test city",
  departurePlatform: null, arrivalPlatform: null, serviceName: null, direction: null };
const quote: OnlineFare = { status: "partial", passenger: { chf: 4.7, product: "City single ticket", productId: "city-ticket", flexibility:"flexible" },
  bicycle: null, checked: "2026-10-07T12:00:00Z", environment: "test" };
const prohibited = (): TransitLeg => ({ ...leg, bicycleEvidence: { permission: "prohibited", fromId: leg.fromId!, toId: leg.toId!,
  departure: leg.departure!.toISOString(), service: leg.service, operator: leg.operator!, conditions: [],
  source: { title: "Dated city rule", url: "https://example.test/city", checked: quote.checked } } });

it("shows a returned city passenger price even when the bicycle ticket or reservation is unknown", () => {
  const fare = fareSummary([leg], DEFAULT_FARE_PROFILE, quote);
  assert.equal(fare.passengerChf, 4.7); assert.equal(fare.totalChf, null);
  assert.equal(fareCardSummary([leg], DEFAULT_FARE_PROFILE, quote).price, "Total needs a fare quote");
  assert.match(fareCardSummary([leg], DEFAULT_FARE_PROFILE, quote).detail, /Passenger: CHF 4.70.*test fare estimate/);
  const withBike = { ...quote, status: "quoted" as const, bicycle: { chf: 3.3, product: "City bicycle", productId: "city-bike", flexibility:"flexible" as const } };
  assert.equal(fare.reservationChf, 0, "The Swiss reservation default does not fill the missing bicycle fare");
  const unresolved: TransitLeg = { ...leg, bicycleEvidence: { ...prohibited().bicycleEvidence!, permission: "unknown",
    conditions: ["Bicycle reservations apply on selected departures; participation unresolved."],
    prerequisites: { bikeTicket: "unknown", bikeReservation: "unknown", reservationUnspecified: false } } };
  assert.equal(fareSummary([unresolved], DEFAULT_FARE_PROFILE, withBike).reservationChf, null);
  assert.equal(fareCardSummary([unresolved], DEFAULT_FARE_PROFILE, withBike).price, "Total needs a fare quote");
  assert.match(fareCardSummary([unresolved], DEFAULT_FARE_PROFILE, withBike).detail, /Passenger: CHF 4.70.*Bicycle ticket: CHF 3.30.*Bicycle reservation: Price to check/);
});
it("quotes and displays passenger travel separately when the selected service prohibits bicycles", () => {
  const denied = prohibited(), query = fareQuery([denied], DEFAULT_FARE_PROFILE)!;
  assert.equal(query.bicycle, false); assert.equal(query.passenger, "full");
  const fare = fareSummary([denied], DEFAULT_FARE_PROFILE, quote);
  assert.equal(fare.prohibited, true); assert.equal(fare.passengerChf, 4.7); assert.equal(fare.totalChf, null);
  const card = fareCardSummary([denied], DEFAULT_FARE_PROFILE, quote);
  assert.match(card.price, /^Passenger · CHF 4.70/); assert.match(card.detail, /not permitted/);
  assert.equal(fareRows([denied], DEFAULT_FARE_PROFILE, quote).rows[1].value, "Not permitted");
});
it("removes bicycle tickets, reservations and prohibition warnings when the bike stays off transit", () => {
  for (const service of [leg, prohibited()]) {
    const query = fareQuery([service], DEFAULT_FARE_PROFILE, false)!;
    assert.equal(query.bicycle, false);
    const fare = fareSummary([service], DEFAULT_FARE_PROFILE, quote, false);
    assert.equal(fare.prohibited, false); assert.equal(fare.bikeChf, 0); assert.equal(fare.reservationChf, 0);
    assert.equal(fare.totalChf, 4.7);
    assert.deepEqual(fareRows([service], DEFAULT_FARE_PROFILE, quote, false).rows.map(r => r.label), ["Passenger"]);
    assert.match(fareCardSummary([service], DEFAULT_FARE_PROFILE, quote, false).price, /^CHF 4.70/);
  }
});
it("keeps missing passenger prices unknown and retains the requested Half Fare entitlement", () => {
  const profile = { ...DEFAULT_FARE_PROFILE, passenger: "half-fare" as const };
  assert.equal(fareQuery([leg], profile, false)!.passenger, "half-fare");
  assert.equal(fareSummary([leg], profile, undefined, false).totalChf, null);
  assert.equal(fareSummary([leg], profile, { ...quote, passenger: { ...quote.passenger!, chf: 3.3 } }, false).totalChf, 3.3);
});

it("labels the complete published fare as passenger plus bicycle and reservation, with passes applied separately", () => {
  const service: TransitLeg = { ...leg, from: "Zürich HB", to: "Baden", fromId: "8503000", toId: "8503504", operator: "SBB", category: "IR", service: "IR35" };
  for (const [profile, passenger, bike, total] of [
    [DEFAULT_FARE_PROFILE, 14.2, 7.1, 21.3],
    [{ passenger: "half-fare", annualBikePass: false }, 7.1, 7.1, 14.2],
    [{ passenger: "ga", annualBikePass: false }, 0, 7.1, 7.1],
    [{ passenger: "ga", annualBikePass: true }, 0, 0, 0],
  ] as const) {
    const result = fareSummary([service], profile), card = fareCardSummary([service], profile);
    assert.equal(result.passengerChf, passenger); assert.equal(result.bikeChf, bike); assert.equal(result.reservationChf, 0); assert.equal(result.totalChf, total);
    assert.ok(card.detail.includes(`Passenger: CHF ${passenger.toFixed(2)}`));
    assert.ok(card.detail.includes(`Bicycle ticket: CHF ${bike.toFixed(2)}`));
    assert.match(card.detail, /Bicycle reservation: CHF 0.00/);
    assert.ok(card.price.startsWith(`CHF ${total.toFixed(2)}`));
  }
  const passengerOnly = fareCardSummary([service], DEFAULT_FARE_PROFILE, undefined, false);
  assert.match(passengerOnly.price, /^CHF 14.20/); assert.doesNotMatch(passengerOnly.detail, /Bicycle/);
});

it("never presents the known IC6 bicycle price as the whole journey price when its passenger fare is missing", () => {
  const service: TransitLeg = { ...leg, from: "Bern", to: "Spiez", fromId: "8507000", toId: "8507483", operator: "SBB", category: "IC", service: "IC6",
    departure: new Date("2026-11-11T16:34:00Z"), arrival: new Date("2026-11-11T17:03:00Z") };
  const result = fareSummary([service], DEFAULT_FARE_PROFILE), card = fareCardSummary([service], DEFAULT_FARE_PROFILE);
  assert.equal(result.passengerChf, null); assert.equal(result.bikeChf, 15); assert.equal(result.reservationChf, 0); assert.equal(result.totalChf, null);
  assert.equal(card.price, "Total needs a fare quote");
  assert.match(card.detail, /Passenger: Price to check.*Bicycle ticket: CHF 15.00.*Bicycle reservation: CHF 0.00/);
});
