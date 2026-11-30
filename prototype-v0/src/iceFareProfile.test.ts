import assert from "node:assert/strict";
import { it } from "node:test";
import { readFileSync } from "node:fs";
import capture from "./fixtures/sargans-chur-ice-2026-11-12.json" with { type: "json" };
import reported from "./fixtures/map-laax-ice-2026-11-12.json" with { type: "json" };
import livePrices from "./fixtures/profile-fare-quotes-2026-11-12.json" with { type: "json" };
import iceJourneyPrice from "./fixtures/map-laax-ice-price-2026-11-12.json" with { type: "json" };
import type { TransitLeg } from "./routing.ts";
import { emptyNetwork } from "./model.ts";
import { addOjpConnections } from "./ojpClient.ts";
import type { OjpConnections } from "./ojp.ts";
import { parseOjpConnections } from "./ojp.ts";
import { carriageForLeg } from "./bicycleCarriage.ts";
import { bicycleStatus } from "./bicycleStatus.ts";
import { readFareProfile, fareSummary, fareCardSummary, DEFAULT_FARE_PROFILE } from "./fares.ts";
import type { OnlineFare } from "./onlineFare.ts";
import { DEFAULT_BICYCLE, readBicycle } from "./travelProfile.ts";
import { guestSettings, personalSettings } from "./travellerProfiles.ts";
import { fareQuery } from "./onlineFare.ts";
import { onlineFareRequest } from "./onlineFareClient.ts";
import { fareTrips, fareRequest, parseFare } from "../server/fareProtocol.ts";
import { createFareHandler } from "../server/fareHandler.ts";
import { resolveStopIdentities } from "../server/stopIdentity.ts";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/fares-2026-09-27/01-${name}.xml`, import.meta.url), "utf8");
const quote = fixture("full").replaceAll("fareprobe", "farequote");
function iceLeg() {
  const n = emptyNetwork(); addOjpConnections(n, capture.data as OjpConnections);
  return [...n.edges.values()].find(e => e.leg.category === "ICE")!.leg;
}
it("recognizes the reported unplanned ICE from OJP Mode.ShortName without guessing from prose", async () => {
  const xml = readFileSync(new URL("./fixtures/map-laax-ice-2026-11-12.xml", import.meta.url), "utf8");
  const parsed = parseOjpConnections(xml, false);
  assert.equal(parsed.length, 1); assert.equal(parsed[0].category, "ICE"); assert.equal(parsed[0].service, "ICE");
  assert.equal(parsed[0].rule?.unplanned, true); assert.equal(parsed[0].rule?.bikeReservation, "unknown");
  parsed[0].stopIdentities = await resolveStopIdentities(parsed[0].reference!.fromRef, parsed[0].reference!.toRef);
  const network = emptyNetwork(); addOjpConnections(network, { legs: parsed, checked: reported.checked, warnings: [] });
  const leg = [...network.edges.values()][0].leg;
  assert.equal(carriageForLeg(leg).bikeReservation, "required");
  assert.match(bicycleStatus(leg).title, /Reservation required/);
  assert.equal(fareSummary([leg], DEFAULT_FARE_PROFILE).reservationChf, 2);
  const missing = xml.replace(/<ShortName>[\s\S]*?<\/ShortName>/, "");
  assert.equal(parseOjpConnections(missing, false)[0].category, "Train", "Display labels alone do not confer policy");
  const bus = xml.replace('<PtMode>rail</PtMode>', '<PtMode>bus</PtMode>');
  assert.equal(parseOjpConnections(bus, false)[0].category, "B");
});
it("golden Sargans–Chur ICE requires reservation with exact evidence and without a successful detail lookup", () => {
  for (const keepEvidence of [true, false]) {
    const leg = iceLeg();
    if (!keepEvidence) { leg.bicycleEvidence = undefined; leg.formation = undefined; }
    assert.equal(carriageForLeg(leg).bikeReservation, "required");
    assert.match(bicycleStatus(leg).title, /Reservation required/);
    assert.equal(fareSummary([leg], DEFAULT_FARE_PROFILE).reservationChf, 2);
  }
  const prohibited = iceLeg(); prohibited.bicycleEvidence!.permission = "prohibited";
  assert.equal(bicycleStatus(prohibited).reservationApplicability, "not-applicable");
});
it("resolves blank profile fields independently and preserves entered age, passes, class and bicycle", () => {
  const guest = readFareProfile(undefined);
  assert.equal(guest.age, 30); assert.equal(guest.passenger, "full"); assert.equal(guest.travelClass, "second");
  assert.deepEqual(readBicycle(guest.bicycle), DEFAULT_BICYCLE);
  const entered = { age: 12, passenger: "half-fare", annualBikePass: true, travelClass: "first", bicycle: { ...DEFAULT_BICYCLE, kind: "child", lengthCm: 130 }, accompaniedBy16Plus: false };
  assert.deepEqual(readFareProfile(entered), entered);
  assert.equal(readFareProfile({ ...entered, age: null }).age, 30);
  assert.equal(readFareProfile({ ...entered, age: 0 }).age, 0);
  assert.equal(guestSettings({ age: 42 }).age, 42);
  assert.equal(personalSettings({ ...guestSettings(), age: null }).fare.age, 30);
});
it("uses supplied passenger age and class in fare XML, product selection, request identity and totals", () => {
  const trip = fareTrips(fixture("trip"))[0], leg = iceLeg();
  const full = fareQuery([leg], DEFAULT_FARE_PROFILE)!;
  assert.equal(full.age, 30); assert.equal(full.travelClass, "second"); assert.equal(full.bicycle, true);
  const profile = readFareProfile({ age: 42, travelClass: "first", passenger: "half-fare", annualBikePass: true });
  const first = fareQuery([leg], profile)!;
  assert.equal(first.age, 42); assert.equal(first.travelClass, "first"); assert.equal(first.bicycle, false);
  assert.notEqual(onlineFareRequest([leg], profile, true, 0).key, onlineFareRequest([leg], DEFAULT_FARE_PROFILE, true, 0).key);
  assert.match(fareRequest(trip, "half-fare", 42, "first"), /<FareClass>firstClass<\/FareClass><Traveller><Age>42<\/Age>/);
  assert.match(fareRequest(trip, "full"), /<Age>30<\/Age>/);
  assert.doesNotMatch(fareRequest(trip, "half-fare", 12), /<EntitlementProductRef>HTA/);
  const firstOffer = parseFare(quote, trip, "full", "first")!;
  const secondOffer = parseFare(quote, trip, "full")!;
  assert.ok(firstOffer.chf > secondOffer.chf);
  const priced = fareSummary([leg], profile, { status: "quoted", environment: "test", checked: capture.checked,
    traveller: { age: 42, travelClass: "first", passenger: "half-fare" }, passenger: firstOffer, bicycle: null });
  assert.equal(priced.totalChf, firstOffer.chf + 2);
  assert.equal(priced.estimated, true);
  assert.equal(fareSummary([leg], DEFAULT_FARE_PROFILE, { status: "quoted", environment: "test", checked: capture.checked,
    traveller: { age: 42, travelClass: "first", passenger: "half-fare" }, passenger: firstOffer, bicycle: null }).passengerChf, null);
});
it("validates traveller inputs and separates server fare caches by age and class", async () => {
  const day = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const xml = fixture("trip").replaceAll("2026-09-29", day), segments = fareTrips(xml)[0].segments;
  const sent: string[] = [];
  const handler = createFareHandler(async (_url, init) => {
    sent.push(String(init?.body)); return new Response(String(init?.body).includes("<OJPTripRequest>") ? xml : quote);
  }, 0, 50000, async () => {});
  const request = (age: unknown, travelClass = "second") => new Request("https://app.example/api/fares/quote", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ segments, age, travelClass, passenger: "full", bicycle: false }) });
  const env = { OJP_FARE_API_KEY: "fixture-only" };
  for (const age of [-1, 121, 12.5, null, "30"]) assert.equal((await handler(request(age), env)).status, 400);
  assert.equal(sent.length, 0);
  const adult = await (await handler(request(30), env)).json();
  const first = await (await handler(request(42, "first"), env)).json();
  assert.equal(first.traveller.age, 42); assert.equal(first.traveller.travelClass, "first");
  assert.ok(first.passenger.chf > adult.passenger.chf); assert.equal(sent.length, 4);
  await handler(request(30), env); assert.equal(sent.length, 4);
  assert.match(sent[3], /<Age>42<\/Age>/);
});
it("shows captured adult, Half Fare, first-class and child totals while retaining ticket restrictions", () => {
  const expected = [17.5, 13.8, 28.1, 13.8];
  for (const [i, captured] of livePrices.reports.slice(1).entries()) {
    const quote = captured.quote as OnlineFare, profile = readFareProfile(quote.traveller);
    const result = fareSummary([iceLeg()], profile, quote);
    assert.equal(result.totalChf, expected[i], captured.name);
    assert.ok(result.totalPrice.known);
    assert.equal(result.totalPrice.offer.provenance.environment, "test");
    assert.notEqual(result.totalPrice.offer.flexibility, "flexible");
    const card = fareCardSummary([iceLeg()], profile, quote);
    assert.match(card.price, /CHF .*estimated/); assert.match(card.detail, /Ticket conditions:/);
    if (i === 0) { assert.match(card.detail, /Only on the quoted train/); assert.match(card.detail, /limited availability/); }
    assert.equal(fareSummary([iceLeg()], profile, { ...quote, passenger: null }).totalChf, null);
  }
});
it("prices the reported complete ICE variant with the SOB S-Bahn bicycle pass coverage", () => {
  const legs = iceJourneyPrice.legs.map(raw => {
    const leg = { ...raw, departure: new Date(raw.departure!), arrival: new Date(raw.arrival!) } as TransitLeg;
    if (leg.category === "Train") { leg.category = "ICE"; leg.service = "ICE"; leg.bicycleEvidence!.service = "ICE"; }
    return leg;
  });
  const fare = fareSummary(legs, DEFAULT_FARE_PROFILE, iceJourneyPrice.quote as OnlineFare);
  assert.equal(fare.passengerChf, 56.4); assert.equal(fare.bikeChf, 15); assert.equal(fare.reservationChf, 2); assert.equal(fare.totalChf, 73.4);
  assert.equal(fare.covered, true); assert.match(fareCardSummary(legs, DEFAULT_FARE_PROFILE, iceJourneyPrice.quote as OnlineFare).price, /CHF 73.40 estimated/);
  const sob = legs.find(l => l.service === "S17")!;
  const replacement = { ...sob, category: "EV", service: "Replacement bus" };
  assert.equal(fareSummary([replacement], DEFAULT_FARE_PROFILE).covered, false);
});
