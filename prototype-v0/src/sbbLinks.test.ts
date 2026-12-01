import assert from "node:assert/strict";
import { it } from "node:test";
import { sbbJourneyLinks, sbbProfileChecklist } from "./sbbLinks.ts";
import { DEFAULT_FARE_PROFILE } from "./fares.ts";
import type { TransitLeg } from "./routing.ts";
const leg = (overrides: Partial<TransitLeg> = {}) => ({ mode: "transit", from: "Zürich HB", to: "Bern", fromId: "8503000", toId: "8507000",
  departure: new Date("2026-11-03T08:02:00Z"), arrival: new Date("2026-11-03T09:00:00Z"), service: "IC8", ...overrides }) as TransitLeg;
it("prefills scheduled Swiss departure, exact stations and bicycle filter without claiming a selected SBB result", () => {
  const url = new URL(sbbJourneyLinks([leg()])[0].url), p = url.searchParams;
  assert.equal(url.origin, "https://www.sbb.ch");
  assert.equal(JSON.parse(p.get("date")!), "2026-11-03"); assert.equal(JSON.parse(p.get("time")!), "09:02");
  assert.equal(JSON.parse(p.get("moment")!), "DEPARTURE");
  assert.deepEqual(JSON.parse(p.get("attributes")!), ["BIKE_TRANSPORT"]);
  assert.deepEqual(JSON.parse(p.get("stops")!).map((s: any) => s.value), ["8503000", "8507000"]);
  assert.equal(p.get("directConnection"), "true"); assert.equal(p.has("selected_trip"), false);
  assert.equal(new URL(sbbJourneyLinks([leg()], false)[0].url).searchParams.has("attributes"), false);
});
it("uses Swiss daylight saving and local calendar day rather than UTC or door-to-door start", () => {
  const p = new URL(sbbJourneyLinks([leg({ departure: new Date("2026-07-02T22:15:00Z") })])[0].url).searchParams;
  assert.equal(JSON.parse(p.get("date")!), "2026-07-03"); assert.equal(JSON.parse(p.get("time")!), "00:15");
});
it("preserves transfer vias but splits transport links across a cycling break", () => {
  const second = leg({ from: "Bern", fromId: "8507000", to: "Thun", toId: "8507100", departure: new Date("2026-11-03T09:10:00Z") });
  const combined = sbbJourneyLinks([leg(), second]); assert.equal(combined.length, 1);
  const p = new URL(combined[0].url).searchParams;
  assert.equal(p.get("via"), "true"); assert.equal(p.has("directConnection"), false);
  assert.deepEqual(JSON.parse(p.get("stops")!).map((s: any) => s.value), ["8503000", "8507000", "8507100"]);
  assert.equal(sbbJourneyLinks([leg(), leg({ mode: "bike" }), second]).length, 2);
  assert.equal(sbbJourneyLinks([leg({ mode: "bike" })]).length, 0);
});
it("uses encoded names when station identity is unresolved and does not invent UIC IDs from SLOIDs", () => {
  const p = new URL(sbbJourneyLinks([leg({ fromId: "ch:1:sloid:3000:0:1", from: "Zürich & HB?" })])[0].url).searchParams;
  assert.equal(p.get("von"), "Zürich & HB?"); assert.equal(p.get("nach"), "Bern"); assert.equal(p.has("stops"), false);
  assert.equal(sbbJourneyLinks([leg({ departure: new Date("invalid") })]).length, 0);
});
it("keeps the selected class distinct from the saved GA class in the SBB confirmation profile", () => {
  const profile = { ...DEFAULT_FARE_PROFILE, age: 42, passenger: "ga" as const, gaClass: "second" as const, travelClass: "first" as const, annualBikePass: true };
  const summary = sbbProfileChecklist(profile);
  assert.match(summary, /age 42/); assert.match(summary, /GA 2nd class · 1st class/);
  assert.match(summary, /1 bicycle · annual Bike Pass/);
  const changed = sbbProfileChecklist({ ...profile, passenger: "half-fare", age: 27 });
  assert.match(changed, /age 27 · Half Fare/); assert.doesNotMatch(changed, /GA 2nd class|age 42/);
});
it("preserves child and dated-pass details without asking passenger-only travellers to add their bicycle pass", () => {
  const profile = { ...DEFAULT_FARE_PROFILE, age: 12, childCard: "junior" as const, existingBikePass: "day" as const, bikePassDate: "2026-11-20" };
  assert.match(sbbProfileChecklist(profile), /Junior Travelcard.*Bike Day Pass \(2026-11-20\)/);
  const noBike = sbbProfileChecklist(profile, false);
  assert.match(noBike, /age 12 · Junior Travelcard/); assert.match(noBike, /no bicycle on public transport/);
  assert.doesNotMatch(noBike, /1 bicycle|Bike Day Pass/);
  assert.match(sbbProfileChecklist({ ...DEFAULT_FARE_PROFILE, age: 0 }), /age 0 · under-six passenger/);
});
it("keeps public SBB URLs within the documented timetable fields and never emits traveller profile fields", () => {
  const publicFields = new Set(["stops", "via", "von", "nach", "date", "time", "moment", "attributes", "directConnection"]);
  for (const journey of [[leg()], [leg({ fromId: "unknown" })], [leg(), leg({ mode: "bike" }), leg()]]) {
    for (const takeBike of [true, false]) for (const { url } of sbbJourneyLinks(journey, takeBike)) {
      for (const key of new URL(url).searchParams.keys()) assert.ok(publicFields.has(key), `Undocumented SBB parameter: ${key}`);
    }
  }
});
it("applies the bicycle filter only after collection, including a custody change without a riding leg", () => {
  const before = leg({ bicycleOnBoard: false });
  const after = leg({ from: "Bern", fromId: "8507000", to: "Thun", toId: "8507100",
    departure: new Date("2026-11-03T09:10:00Z"), bicycleOnBoard: true });
  const links = sbbJourneyLinks([before, after], true);
  assert.equal(links.length, 2);
  assert.equal(links[0].takeBike, false);
  assert.equal(links[1].takeBike, true);
  assert.equal(new URL(links[0].url).searchParams.has("attributes"), false);
  assert.deepEqual(JSON.parse(new URL(links[1].url).searchParams.get("attributes")!), ["BIKE_TRANSPORT"]);
});
