import assert from "node:assert/strict";
import { it } from "node:test";
import { bundledHrdfReservations, enrichHrdfReservation, lookupHrdfReservation, mergeHrdfReservation, type HrdfReservations } from "../server/hrdfReservations.ts";
import { interpretBicycleAttributes } from "./bicycleCarriage.ts";
import type { OjpReference } from "./ojp.ts";
import boundaryFixtures from "./fixtures/hrdf-boundaries-2026-11-28.json" with { type: "json" };

const id = "ch:1:sjyid:100001:test";
const ref: OjpReference = { journeyRef: id, operatingDay: "2026-11-03", fromRef: "8500010", toRef: "8507000",
  fromOrder: 1, toOrder: 4, departure: "2026-11-03T07:00:00Z", arrival: "2026-11-03T08:10:00Z", bikeFiltered: false, attributes: [] };
function data(): HrdfReservations { return { feed: { source: "https://opentransportdata.swiss/en/cookbook/timetable-cookbook/hafas-rohdaten-format-hrdf/",
  url: "https://data.opentransportdata.swiss/fixture", edition: "fixture", checked: "2026-11-02", validFrom: "2026-11-03", validThrough: "2026-11-04" },
  journeys: { [id]: [{ days: "F0", stops: [["8500010", null, 480], ["8500090", 485, 486], ["8503000", 510, 511], ["8507000", 550, null]], vr: [[1, 2, null]] }] } }; }
it("matches exact SJYID, operating day, scheduled times and any overlapping reservation section", () => {
  const d = data(); assert.equal(lookupHrdfReservation(ref, d).status, "matched");
  assert.equal(lookupHrdfReservation({ ...ref, journeyRef: id + "x" }, d).status, "no-match");
  assert.equal(lookupHrdfReservation({ ...ref, departure: "2026-11-03T07:01:00Z" }, d).status, "no-match");
  assert.equal(lookupHrdfReservation({ ...ref, departure: "2026-11-03T07:00:59Z" }, d).status, "no-match");
  assert.equal(lookupHrdfReservation({ ...ref, fromRef: "8503000", departure: "2026-11-03T07:31:00Z" }, d).status, "no-match");
  assert.equal(lookupHrdfReservation({ ...ref, operatingDay: "2026-11-05" }, d).status, "out-of-period");
  assert.equal(lookupHrdfReservation({ ...ref, fromRef: "ch:1:sloid:10:0:3" }, d).status, "unmatched-section");
});
it("honours service and attribute date masks after the two prefix bits", () => {
  const d = data(); const v = d.journeys[id][0];
  v.days = "D0"; // 11 prefix, first day 0, second day 1.
  assert.equal(lookupHrdfReservation(ref, d).status, "no-match");
  const next = { ...ref, operatingDay: "2026-11-04", departure: "2026-11-04T07:00:00Z", arrival: "2026-11-04T08:10:00Z" };
  assert.equal(lookupHrdfReservation(next, d).status, "matched");
  v.vr[0][2] = "E0"; // Reservation only on first day.
  assert.equal(lookupHrdfReservation(next, d).status, "no-match");
});
it("retains operating-day identity across midnight and refuses ambiguous variants", () => {
  const d = data(); const v = d.journeys[id][0];
  v.stops = v.stops.map(([stop, a, b]) => [stop, a === null ? null : a + 1440, b === null ? null : b + 1440]);
  const overnight = { ...ref, departure: "2026-11-04T07:00:00Z", arrival: "2026-11-04T08:10:00Z" };
  assert.equal(lookupHrdfReservation(overnight, d).status, "matched");
  d.journeys[id].push({ ...v, vr: [] });
  assert.equal(lookupHrdfReservation(overnight, d).status, "ambiguous");
});
it("adds required reservation without granting permission, erasing bans or disguising conflicts", () => {
  const check = lookupHrdfReservation(ref, data());
  const unknown = mergeHrdfReservation(interpretBicycleAttributes([]), check);
  assert.equal(unknown.permission, "unknown"); assert.equal(unknown.bikeReservation, "required");
  const ban = mergeHrdfReservation(interpretBicycleAttributes([{ code: "A__VN", text: "", scope: "service" }]), check);
  assert.equal(ban.permission, "prohibited");
  const exempt = mergeHrdfReservation(interpretBicycleAttributes([{ code: "note", text: "Bicycles: No reservation required", scope: "service" }]), check);
  assert.equal(exempt.bikeReservation, "unknown"); assert.match(exempt.notes.join(" "), /conflicting reservation/);
  const missing = mergeHrdfReservation(interpretBicycleAttributes([]), { ...check, status: "no-match" });
  assert.equal(missing.bikeReservation, "unknown");
});
it("loads a bounded national shard and identifies an actual STI31 bicycle-reservation journey", async () => {
  const journeyRef = "ch:1:sjyid:100118:plan:03353be7-a753-4e0c-9289-da0920a1805b";
  const d = await bundledHrdfReservations(journeyRef);
  assert.ok(Object.keys(d.journeys).length < 1500);
  const actual = { ...ref, journeyRef, fromRef: "8507180", toRef: "8576542", departure: "2026-11-03T05:03:00Z", arrival: "2026-11-03T05:27:00Z" };
  assert.equal(lookupHrdfReservation(actual, d).status, "matched");
  const rule = await enrichHrdfReservation(interpretBicycleAttributes([], true), actual);
  assert.equal(rule.bikeReservation, "required");
  const unplanned = await enrichHrdfReservation({ ...interpretBicycleAttributes([]), unplanned: true }, actual);
  assert.equal(unplanned.bikeReservation, "unknown"); assert.equal(unplanned.reservationTimetable?.status, "no-match");
});
it("selects the reviewed HRDF edition on each side of the December operating-day boundary",async()=>{
  for(const fixture of boundaryFixtures.cases){
    const reference=fixture.reference as OjpReference;
    const data=await bundledHrdfReservations(reference.journeyRef,reference.operatingDay);
    assert.deepEqual(data.feed,fixture.feed);
    assert.equal(lookupHrdfReservation(reference,data).status,"matched");
    const rule=await enrichHrdfReservation(interpretBicycleAttributes([]),reference);
    assert.equal(rule.bikeReservation,"required");assert.equal(rule.permission,"unknown");
    assert.equal(rule.reservationTimetable?.validThrough,fixture.feed.validThrough);
    assert.equal(lookupHrdfReservation({...reference,departure:new Date(Date.parse(reference.departure)+60000).toISOString()},data).status,"no-match");
  }
  // A cache entry for one year must never be reused for another year.
  const future=boundaryFixtures.cases[1].reference;
  assert.equal((await bundledHrdfReservations(future.journeyRef,"2026-12-12")).feed.validThrough,"2026-12-12");
  assert.equal((await bundledHrdfReservations(future.journeyRef,"2026-12-13")).feed.validFrom,"2026-12-13");
  const outside=await enrichHrdfReservation(interpretBicycleAttributes([]),{...future,operatingDay:"2027-12-12"} as OjpReference);
  assert.equal(outside.reservationTimetable?.status,"out-of-period");assert.equal(outside.bikeReservation,"unknown");
});
