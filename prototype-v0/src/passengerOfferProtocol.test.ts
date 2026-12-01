import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { fareTrips, parseFare, parseFareComparison } from "../server/fareProtocol.ts";
import { createFareHandler } from "../server/fareHandler.ts";
import { signFareTrip } from "../server/retainedFare.ts";
import { fareQuery, type FareQuery, type OnlineFare } from "./onlineFare.ts";
import { DEFAULT_FARE_PROFILE } from "./fares.ts";
import type { TransitLeg } from "./routing.ts";

const fixture = (kind: string) => readFileSync(new URL(`./fixtures/fares-2026-09-27/01-${kind}.xml`, import.meta.url), "utf8");
const trip = fareTrips(fixture("trip"))[0];
type Product = { id: string; price?: number; travelClass?: "first" | "second"; currency?: string; card?: string;
  from?: string; to?: string; resultId?: string; proto?: boolean; name?: string; extra?: string; scopeExtra?: string };
function delivery(products: Product[]) {
  return `<OJPFareDelivery><Status>true</Status>${products.map(p => `<FareResult><Id>${p.resultId ?? "farequote"}</Id><TripFareResult>
    <FromLegIdRef>${p.from ?? trip.firstLeg}</FromLegIdRef><ToLegIdRef>${p.to ?? trip.lastLeg}</ToLegIdRef>${p.scopeExtra ?? ""}<FareProduct>
    <FareProductId>${p.id}</FareProductId><FareProductName>${p.name ?? (p.id === "125" ? "Streckenbillett" : "Sparbillett")}</FareProductName>
    <FareAuthorityRef>ch:1:NOVA</FareAuthorityRef>${p.price === undefined ? "" : `<Price>${p.price}</Price>`}<NetPrice>0.01</NetPrice>
    <Currency>${p.currency ?? "CHF"}</Currency><FareClass>${p.travelClass ?? "second"}Class</FareClass>
    ${p.card ? `<RequiredCard>${p.card}</RequiredCard>` : ""}${p.proto ? "<ProtoProduct>true</ProtoProduct>" : ""}${p.extra ?? ""}
    </FareProduct></TripFareResult></FareResult>`).join("")}</OJPFareDelivery>`;
}

it("retains the ordinary baseline and its cheaper same-class Supersaver without a second discount", () => {
  const xml = delivery([{ id: "125", price: 60, card: "HTA" }, { id: "84004", price: 29.6, card: "HTA" }]);
  const result = parseFareComparison(xml, trip, "half-fare");
  assert.equal(result.baseline?.productId, "125"); assert.equal(result.baseline?.chf, 60);
  assert.equal(parseFare(xml, trip, "half-fare")?.chf, 60, "legacy baseline selection is unchanged");
  assert.equal(result.alternatives.length, 1);
  assert.deepEqual(result.alternatives[0], { chf: 29.6, productId: "84004", product: "Sparbillett", flexibility: "train-bound",
    availability: "capacity-limited", currency: "CHF", travelClass: "second", requiredCards: ["HTA"],
    scope: { fromLegId: trip.firstLeg, toLegId: trip.lastLeg }, conditions: [], conditionsVerified: true, authorityRef: "ch:1:NOVA" });
});

it("does not turn incomplete, incompatible or unclassified products into cheaper alternatives", () => {
  const invalid: Product[] = [
    { id: "84004", price: 1, travelClass: "first" }, { id: "84004", price: 2, currency: "EUR" },
    { id: "84004", price: 3, card: "HTA" }, { id: "84004", price: 4, card: "another-card" },
    { id: "84004", price: 5, from: "another-leg" }, { id: "84004", price: 6, to: "another-leg" },
    { id: "84004", price: 7, resultId: "another-trip" }, { id: "84004", price: 8, proto: true },
    { id: "84004" }, { id: "84004", price: -1 }, { id: "2361", price: 9 },
    { id: "unknown-product", name: "Unreviewed discount", price: 10 },
    { id: "80040", name: "Spartageskarte", price: 11 }, { id: "84019", name: "Sparbillett", price: 12 },
    { id: "84004", price: 80 }, { id: "84004", price: 90 },
  ];
  const result = parseFareComparison(delivery([{ id: "125", price: 80 }, ...invalid, { id: "84004", price: 35 }]), trip, "full");
  assert.equal(result.baseline?.chf, 80);
  assert.deepEqual(result.alternatives.map(o => o.chf), [35]);
});

it("checks supplied product and required-card validity, quotas, categories and scope warnings", () => {
  const start = trip.segments[0].departure, end = new Date(Date.parse(trip.segments.at(-1)!.arrival) + 60000).toISOString();
  const period = `<ValidityPeriod><StartTime>${start}</StartTime><EndTime>${end}</EndTime></ValidityPeriod>`;
  const invalid: Product[] = [
    { id: "84004", price: 1, extra: "<FareQuota>0</FareQuota>" },
    { id: "84004", price: 2, extra: "<FareQuota>-1</FareQuota>" },
    { id: "84004", price: 3, extra: "<ValidFor>Child</ValidFor>" },
    { id: "84004", price: 4, extra: `<ValidityPeriod><EndTime>${start}</EndTime></ValidityPeriod>` },
    { id: "84004", price: 5, extra: "<ValidityPeriod><StartTime>invalid</StartTime></ValidityPeriod>" },
    { id: "84004", price: 6, extra: `<RequiredCard><EntitlementProductRef>HTA</EntitlementProductRef><ValidityPeriod><EndTime>${start}</EndTime></ValidityPeriod></RequiredCard>` },
    { id: "84004", price: 7, scopeExtra: "<ErrorCondition><ErrorText>FARE_ADDITIONALTICKETS</ErrorText></ErrorCondition>" },
  ];
  const valid = { id: "84004", price: 35, extra: `${period}<FareQuota>2</FareQuota><ValidFor>Adult</ValidFor>` };
  const result = parseFareComparison(delivery([{ id: "125", price: 80 }, ...invalid, valid]), trip, "half-fare");
  assert.deepEqual(result.alternatives.map(o => o.chf), [35]);
  assert.deepEqual(result.alternatives[0].validity, { from: start, until: end });
});

it("preserves supplied conditions but excludes unhandled validity and booking constraints from cheaper recommendations", () => {
  const extras = ["<ValidityDuration>PT1H</ValidityDuration>", "<ValidityDuration>P1D</ValidityDuration>",
    "<ValidityDurationText><Text>Only before 09:00</Text></ValidityDurationText>",
    "<ValidityTariffZones><TariffZone>Example zone</TariffZone></ValidityTariffZones>",
    "<BookingArrangements><BookingArrangement><BookingNotes><BookingNote><Text>Refund only before departure</Text></BookingNote></BookingNotes></BookingArrangement></BookingArrangements>",
    "<Extension><RefundConditions><Text>Special refund rule</Text></RefundConditions></Extension>"];
  const result = parseFareComparison(delivery([{ id: "125", price: 80 }, ...extras.map((extra, i) => ({ id: "84004", price: i + 1, extra }))]), trip, "full");
  assert.deepEqual(result.alternatives, []);
  const restricted = parseFareComparison(delivery([{ id: "84004", price: 20, extra: extras[4] }]), trip, "full").baseline!;
  assert.equal(restricted.flexibility, "train-bound"); assert.equal(restricted.conditionsVerified, false);
  assert.ok(restricted.conditions?.includes("Refund only before departure"));
  assert.match(restricted.conditions!.join(" "), /not been verified/);
  assert.equal(parseFareComparison(delivery([{ id: "125", price: 50, extra: extras[0] }]), trip, "full").baseline?.flexibility, "unknown");
});

it("retains a response containing only a restricted baseline honestly and deduplicates cheaper offers", () => {
  const only = parseFareComparison(delivery([{ id: "84004", price: 32.6 }]), trip, "full");
  assert.equal(only.baseline?.chf, 32.6); assert.equal(only.baseline?.flexibility, "train-bound");
  assert.deepEqual(only.alternatives, []);
  const duplicate = { id: "84004", price: 35 };
  const compared = parseFareComparison(delivery([{ id: "125", price: 80 }, duplicate, duplicate]), trip, "full");
  assert.equal(compared.alternatives.length, 1);
  const unavailable = parseFareComparison(delivery([{ id: "84004", price: 2, resultId: "another-trip" }]), trip, "full");
  assert.equal(unavailable.baseline, null); assert.deepEqual(unavailable.alternatives, []);
});

it("bounds returned alternatives after sorting eligible offers by their actual amount", () => {
  const offers = Array.from({ length: 12 }, (_, i) => ({ id: "84004", price: 20 - i }));
  const result = parseFareComparison(delivery([{ id: "125", price: 80 }, ...offers]), trip, "full");
  assert.deepEqual(result.alternatives.map(o => o.chf), [9, 10, 11, 12, 13, 14, 15, 16]);
});

async function retainedQuery(profile: Partial<FareQuery> = {}) {
  const day = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
  const selected = fareTrips(fixture("trip").replaceAll("2026-09-29", day))[0];
  const env = { OJP_API_KEY: "retained-fixture-key", OJP_FARE_API_KEY: "fare-fixture-key" };
  const query: FareQuery = { segments: selected.segments, passenger: "full", age: 30, travelClass: "second", bicycle: false,
    sources: [await signFareTrip(selected, env.OJP_API_KEY)], ...profile };
  const request = () => new Request("https://app.example/api/fares/quote", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(query) });
  return { query, env, request };
}

it("preserves scoped passenger alternatives and test provenance without another upstream request", async () => {
  const { query, env, request } = await retainedQuery({ passenger: "half-fare", age: 42, travelClass: "first", bicycle: true });
  const sent: string[] = [];
  const handler = createFareHandler(async (_url, init) => {
    const body = String(init?.body); sent.push(body); assert.doesNotMatch(body, /<OJPTripRequest>/);
    return new Response(body.includes("<PassengerCategory>Bicycle") ? fixture("bicycle").replaceAll("fareprobe", "farequote")
      : delivery([{ id: "125", price: 90, travelClass: "first", card: "HTA" }, { id: "84004", price: 41, travelClass: "first", card: "HTA" }]));
  }, 0, 50000, async () => {});
  const response = await handler(request(), env), result = await response.json() as OnlineFare;
  assert.equal(response.status, 200); assert.equal(result.status, "quoted");
  assert.equal(result.passenger?.chf, 90); assert.equal(result.passengerAlternatives?.[0].chf, 41);
  assert.equal(result.bicycle?.chf, 25.5); assert.equal(result.environment, "test");
  assert.equal(result.itinerarySource, "retained"); assert.ok(Number.isFinite(Date.parse(result.checked)));
  assert.deepEqual(result.traveller, { age: 42, travelClass: "first", passenger: "half-fare" });
  assert.deepEqual(result.segments, query.segments);
  assert.equal(sent.length, 2, "one passenger request and one bicycle request");
  assert.match(sent[0], /<FareClass>firstClass<\/FareClass><Traveller><Age>42<\/Age>/);
  assert.match(sent[0], /<EntitlementProductRef>HTA/);
  const cached = await (await handler(request(), env)).json() as OnlineFare;
  assert.deepEqual(cached.passengerAlternatives, result.passengerAlternatives); assert.equal(sent.length, 2);
});

it("keeps child-profile response prices intact and rejects an extra HTA requirement", async () => {
  const { env, request } = await retainedQuery({ passenger: "half-fare", age: 12 });
  let calls = 0;
  const handler = createFareHandler(async (_url, init) => {
    calls++; const body = String(init?.body); assert.match(body, /<Age>12<\/Age>/); assert.doesNotMatch(body, /<EntitlementProductRef>HTA/);
    return new Response(delivery([{ id: "125", price: 40, extra: "<ValidFor>Child</ValidFor>" },
      { id: "84004", price: 21, extra: "<ValidFor>Child</ValidFor>" }, { id: "84004", price: 10, card: "HTA" },
      { id: "84004", price: 5, extra: "<ValidFor>Adult</ValidFor>" }]));
  }, 0, 50000, async () => {});
  const result = await (await handler(request(), env)).json() as OnlineFare;
  assert.equal(result.passenger?.chf, 40); assert.deepEqual(result.passengerAlternatives?.map(o => o.chf), [21]);
  assert.equal(calls, 1);
});

it("never returns alternative scope evidence for a changed retained itinerary", async () => {
  const { query, env, request } = await retainedQuery();
  query.segments = structuredClone(query.segments);
  query.segments[0].arrival = new Date(Date.parse(query.segments[0].arrival) + 60000).toISOString();
  let calls = 0;
  const handler = createFareHandler(async () => { calls++; return new Response(delivery([{ id: "125", price: 80 }, { id: "84004", price: 30 }])); }, 0, 50000, async () => {});
  const result = await (await handler(request(), env)).json() as OnlineFare;
  assert.equal(result.status, "unavailable"); assert.equal(result.passenger, null);
  assert.equal(result.passengerAlternatives, undefined); assert.equal(result.segments, undefined); assert.equal(calls, 0);
});

it("keeps individual passenger requests available when group or other-pass discounts are deferred", () => {
  const segment = trip.segments[0];
  const leg: TransitLeg = { mode: "transit", from: segment.fromName!, to: segment.toName!, fromId: segment.from, toId: segment.to,
    departure: new Date(segment.departure), arrival: new Date(segment.arrival), service: "IR35", operator: "SBB", category: "IR",
    departurePlatform: null, arrivalPlatform: null, serviceName: null, direction: null };
  const base = { ...DEFAULT_FARE_PROFILE, age: 42, travelClass: "first" as const, passenger: "half-fare" as const };
  const otherPass = { name: "Unreviewed regional pass", operator: "Example", coverage: "Example zone", validThrough: "2025-01-01" };
  for (const profile of [{ ...base, otherPass }, { ...base, organizedGroup: true }, { ...base, otherPass, organizedGroup: true }]) {
    const query = fareQuery([leg], profile)!;
    assert.ok(query); assert.equal(query.age, 42); assert.equal(query.travelClass, "first"); assert.equal(query.passenger, "half-fare");
    assert.doesNotMatch(JSON.stringify(query), /Unreviewed regional pass|organizedGroup/);
    if ("organizedGroup" in profile) assert.equal(query.bicycle, false, "no group bicycle pricing is introduced");
  }
  assert.equal(fareQuery([leg], { ...base, otherPass, passValidThrough: "2025-01-01" }), null, "the requested Half Fare card must still be valid");
});
