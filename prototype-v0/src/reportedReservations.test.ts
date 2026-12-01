import assert from "node:assert/strict";
import { it } from "node:test";
import captured from "./fixtures/reported-reservations-2026-11-10.json" with { type: "json" };
import policies from "./fixtures/provider-reservation-policies-2026-11-10.json" with { type: "json" };
import { searchSections } from "./searchTimetable.ts";
import { transitLegsFromSections } from "./itinerary.ts";
import { carriageForLeg } from "./bicycleCarriage.ts";
import { bicycleStatus } from "./bicycleStatus.ts";
import { emptyNetwork } from "./model.ts";
import { addSections } from "./timetable.ts";

for (const request of captured.requests) it(`resolves every captured Luzern–Jona reservation at ${new URL(request.url).searchParams.get("time")}`, () => {
  const network = emptyNetwork();
  // Coordinate-based endpoint walks have no stop IDs; cycling handles those.
  for (const sections of searchSections(request.response)) assert.equal(addSections(network, sections.filter(s => !!s.journey)), 0);
  const legs = [...network.edges.values()].map(e => e.leg).filter(l => l.mode === "transit");
  assert.ok(legs.length > 10);
  for (const leg of legs) {
    assert.equal(carriageForLeg(leg).bikeReservation, "not-required", `${leg.operator} ${leg.service}`);
    assert.equal(bicycleStatus(leg).reservationBasis?.label, "Published rule");
    // The general fallback also accepts legacy payloads that lack absence flags.
    const old = structuredClone(leg);
    delete old.bicycleEvidence!.prerequisites!.reservationUnspecified;
    delete old.bicycleEvidence!.prerequisites!.conditionsChecked;
    assert.equal(carriageForLeg(old).bikeReservation, "not-required");
  }
});

for (const row of policies.cases) it(`preserves ${row.operator} ${row.category} policy across the fallback adapter`, () => {
  const make = (attributes: Record<string, string>) => transitLegsFromSections(searchSections({connections:[{legs:[{
    stopid:"8503000",name:"Swiss origin",lat:47.37,lon:8.54,departure:"2026-11-10 12:00:00",
    exit:{stopid:"8507000",name:"Swiss destination",lat:46.95,lon:7.44,arrival:"2026-11-10 12:30:00"},
    type:"train","*G":row.category,operator:row.operator,line:row.service,
    "*L":row.service.replace(/^(?:B|BUS|TRAM|T|S|RE|R|IR)\s*(?=\d)/,""),attributes,
  }]}]})[0])[0];
  for (const attributes of [{}, {"0_8.6_R":"Platzreservierung möglich"}, {"1_4.2_VB":"VELOS: Platzzahl eingeschränkt"}]) {
    assert.equal(carriageForLeg(make(attributes)).bikeReservation,"not-required");
  }
  assert.equal(carriageForLeg(make({"0_1.5_VR":"VELOS: Reservierung obligatorisch"})).bikeReservation,"required");
  assert.equal(carriageForLeg(make({"note":"Bicycles: reservation requirement unknown"})).bikeReservation,"not-required");
  assert.equal(carriageForLeg(make({"0_1.6_VN":"VELOS: Keine Beförderung möglich"})).permission,"prohibited");
});
