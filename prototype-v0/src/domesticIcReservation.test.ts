import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { addOjpConnections, applyBicycleEvidence } from "./ojpClient.ts";
import { carriageForLeg, evaluateCarriageForLeg, bicycleJourneySummary, interpretBicycleAttributes, withTripInfoRule } from "./bicycleCarriage.ts";
import { sbbIcReservation } from "./operatorBicycleRules.ts";
import { emptyNetwork, DEFAULT_OPTIONS, type Solution } from "./model.ts";
import { applyRealtimeService, applySelectedRealtimeService } from "./realtimeService.ts";
import { realtimeJourney, type RealtimePlatforms } from "./realtimeJourney.ts";
import { realtimeKey } from "./realtime.ts";
import { refreshPublishedRoutingEvidence } from "./routingEvidenceSnapshot.ts";
import { RoutingRevisions } from "./routingRevision.ts";
import { swissDateTimeInput } from "./departure.ts";
import { parseOjpDetails, type OjpConnections, type OjpDetails } from "./ojp.ts";
import type { TransitLeg, Journey } from "./routing.ts";

// Actual v113 response fields, before the correction. Mutations below are
// synthetic counterexamples; they are not newly observed provider responses.
const captured = JSON.parse(readFileSync(new URL("./fixtures/zurich-laax-ic-2026-11-29.json", import.meta.url), "utf8")) as OjpConnections;
function network() {
  const result = emptyNetwork();
  addOjpConnections(result, structuredClone(captured));
  return result;
}
function sample(number = "903", to = "Chur"): TransitLeg {
  return [...network().edges.values()].find(({ leg }) => leg.formationReference?.trainNumber === number && leg.to === to)!.leg;
}
function at(instant: string): TransitLeg {
  const leg = sample();
  leg.departure = new Date(instant); leg.arrival = new Date(+leg.departure + 74 * 60_000);
  const day = swissDateTimeInput(leg.departure).slice(0, 10);
  for (const ref of [leg.ojp!, leg.formationReference!]) {
    ref.departure = leg.departure.toISOString(); ref.arrival = leg.arrival.toISOString(); ref.operatingDay = day;
  }
  leg.bicycleEvidence!.departure = leg.departure.toISOString();
  return leg;
}
function details(leg: TransitLeg, attributes: Parameters<typeof interpretBicycleAttributes>[0] = []): OjpDetails {
  return { checked: captured.checked, rule: interpretBicycleAttributes(attributes),
    formationReference: structuredClone(leg.formationReference), stopIdentities: structuredClone(leg.stopIdentities) };
}

it("resolves captured generic IC903 and its Sargans/Landquart exits without inventing IC3", () => {
  for (const to of ["Chur", "Sargans", "Landquart"]) {
    const leg = sample("903", to);
    assert.equal(leg.service, "IC"); assert.equal(leg.serviceName, "IC");
    assert.equal(leg.bicycleEvidence!.prerequisites!.bikeReservation, "unknown");
    assert.equal(leg.bicycleEvidence!.reservationTimetable!.status, "no-match");
    const result = carriageForLeg(leg);
    assert.equal(result.permission, "confirmed"); assert.equal(result.bikeReservation, "not-required");
    assert.equal(result.bikeTicket, "required"); assert.equal(result.capacityAvailability, "unknown");
    assert.equal(result.capacity?.subjectToSpace, true);
    assert.equal(result.reservationSource?.checked, "2026-11-29");
    assert.match(result.reservationSource!.url, /sbb\.ch/);
    assert.doesNotMatch(bicycleJourneySummary([leg])!, /not verified/);
  }
  assert.equal(carriageForLeg(sample("567")).bikeReservation, "not-required", "captured IC3 keeps its existing calendar");
  assert.equal(carriageForLeg(sample("275")).bikeReservation, "required", "captured ICE275 keeps its exact requirement");
});

it("uses the existing seasonal calendar for the identified ordinary IC family", () => {
  for (const [date, expected] of [
    ["2025-12-14", "not-required"], ["2026-03-20", "not-required"], ["2026-03-21", "required"],
    ["2026-04-02", "required"], ["2026-04-06", "required"], ["2026-05-13", "required"],
    ["2026-05-14", "required"], ["2026-05-25", "required"], ["2026-06-01", "not-required"],
    ["2026-06-05", "required"], ["2026-08-01", "required"], ["2026-10-31", "required"],
    ["2026-11-01", "not-required"], ["2026-11-29", "not-required"], ["2026-12-12", "not-required"],
  ]) assert.equal(sbbIcReservation(at(`${date}T10:38:00+01:00`)), expected, date);
  assert.equal(sbbIcReservation(at("2026-10-31T23:30:00Z")), "not-required", "Swiss date is 1 November");
});

it("bounds the train-number allocation to the reviewed timetable including Swiss midnight", () => {
  for (const instant of ["2025-12-13T10:38:00+01:00", "2026-12-12T23:00:00Z", "2027-01-10T10:38:00+01:00"])
    assert.equal(sbbIcReservation(at(instant)), "unknown", instant);
  assert.equal(sbbIcReservation(at("2026-12-12T21:30:00Z")), "not-required", "both ends remain on 12 December in Switzerland");
  assert.equal(sbbIcReservation(at("2026-12-12T22:00:00Z")), "unknown", "arrival crosses the timetable boundary");
  const invalid = sample(); invalid.departure = new Date(NaN);
  assert.equal(sbbIcReservation(invalid), "unknown");
});

it("does not infer an IC exemption from geography, names, opaque IDs or inconsistent service identity", () => {
  const changes: [string, (leg: TransitLeg) => void][] = [
    ["missing train reference", leg => { delete leg.formationReference; }],
    ["missing OJP reference", leg => { delete leg.ojp; }],
    ["unreviewed number", leg => { leg.formationReference!.trainNumber = "1080"; }],
    ["opaque journey contains 903", leg => { leg.formationReference!.trainNumber = "999"; }],
    ["different train reference", leg => { leg.formationReference!.journeyRef = "another-service"; }],
    ["missing journey identity", leg => { leg.formationReference!.journeyRef = leg.ojp!.journeyRef = ""; }],
    ["missing boarding reference", leg => { leg.ojp!.fromRef = ""; }],
    ["missing alighting reference", leg => { leg.ojp!.toRef = ""; }],
    ["missing refs with numeric station IDs", leg => { leg.fromId = "8503000"; leg.toId = "8509000"; leg.ojp!.fromRef = leg.ojp!.toRef = ""; }],
    ["different operating day", leg => { leg.formationReference!.operatingDay = "2026-11-28"; }],
    ["both operating days stale", leg => { leg.formationReference!.operatingDay = leg.ojp!.operatingDay = "2026-11-28"; }],
    ["wrong train operator", leg => { leg.formationReference!.operator = "ojp:72"; }],
    ["wrong service operator", leg => { leg.operator = "ojp:72"; }],
    ["wrong EVU", leg => { leg.formationReference!.evu = "DB"; }],
    ["mismatched train departure", leg => { leg.formationReference!.departure = "2026-11-29T09:39:00Z"; }],
    ["mismatched OJP arrival", leg => { leg.ojp!.arrival = "2026-11-29T11:52:00Z"; }],
    ["invalid interval order", leg => { leg.ojp!.toOrder = leg.ojp!.fromOrder; }],
    ["increasing negative stop orders", leg => { leg.ojp!.fromOrder = -2; leg.ojp!.toOrder = -1; }],
    ["mismatched train endpoint", leg => { leg.formationReference!.to = "Basel SBB"; }],
    ["contradictory display name", leg => { leg.serviceName = "IC4"; }],
    ["unknown official identities", leg => { delete leg.stopIdentities; }],
    ["wrong identity reference", leg => { leg.stopIdentities!.arrival!.ref = "another-stop"; }],
    ["outside reviewed corridor", leg => { leg.stopIdentities!.arrival!.stationId = "8500010"; }],
    ["same official station", leg => { leg.stopIdentities!.arrival!.stationId = "8503000"; }],
  ];
  for (const [name, change] of changes) {
    const leg = sample(); assert.equal(sbbIcReservation(leg), "not-required"); change(leg);
    assert.equal(sbbIcReservation(leg), "unknown", name);
  }
  for (const category of ["ICE", "EC", "RJX"]) {
    const leg = sample(); leg.category = category;
    assert.equal(sbbIcReservation(leg), "required", category);
  }
  const north = sample(); north.stopIdentities!.arrival!.stationId = "8503400";
  assert.equal(sbbIcReservation(north), "required", "international IC corridor remains stronger");
});

it("recognizes a consistent reverse-direction IC900 section but not a copied outbound reference", () => {
  const leg = sample(), from = leg.from, fromId = leg.fromId, fromRef = leg.ojp!.fromRef;
  leg.from = leg.to; leg.fromId = leg.toId; leg.to = from; leg.toId = fromId;
  [leg.stopIdentities!.departure, leg.stopIdentities!.arrival] = [leg.stopIdentities!.arrival, leg.stopIdentities!.departure];
  leg.ojp!.fromRef = leg.ojp!.toRef; leg.ojp!.toRef = fromRef;
  assert.equal(sbbIcReservation(leg), "unknown", "endpoint names in the copied reference are stale");
  leg.formationReference!.from = leg.from!; leg.formationReference!.to = leg.to!;
  leg.formationReference!.trainNumber = "900";
  leg.formationReference!.journeyRef = leg.ojp!.journeyRef = "synthetic-reverse-900";
  assert.equal(sbbIcReservation(leg), "not-required");
});

it("keeps exact reservation requirements, conflicts and bicycle bans stronger than the calendar", () => {
  const leg = sample();
  const required = details(leg, [{ code: "A__VR", text: "VELOS: Reservierung obligatorisch", scope: "service" }]);
  const updated = applyRealtimeService(leg, required);
  assert.equal(carriageForLeg(updated).bikeReservation, "required");
  const conflict = { ...updated, bicycleEvidence: withTripInfoRule(updated.bicycleEvidence!,
    interpretBicycleAttributes([{ code: "I", text: "Bicycles: No reservation required", scope: "service" }]), captured.checked) };
  assert.equal(carriageForLeg(conflict).bikeReservation, "unknown");
  const unresolved = sample(); unresolved.bicycleEvidence!.prerequisites!.reservationUnspecified = false;
  assert.equal(carriageForLeg(unresolved).bikeReservation, "unknown");
  const banned = applyRealtimeService(leg, details(leg, [{ code: "A__VN", text: "VELOS: Keine Beförderung möglich", scope: "service" }]));
  assert.equal(carriageForLeg(banned).permission, "prohibited");
  assert.match(bicycleJourneySummary([banned])!, /prohibits bicycles/);
});

it("invalidates cached carriage on nested train and OJP identity mutations", () => {
  const mutations: ((leg: TransitLeg) => void)[] = [
    leg => { leg.formationReference!.trainNumber = "999"; },
    leg => { leg.formationReference!.from = "Other station"; },
    leg => { leg.ojp!.journeyRef = "different"; },
    leg => { leg.ojp!.departure = "2026-11-29T09:39:00Z"; },
    leg => { leg.ojp!.arrival = "2026-11-29T10:53:00Z"; },
    leg => { leg.ojp!.toOrder = 0; },
  ];
  for (const mutate of mutations) {
    const leg = sample(); assert.equal(carriageForLeg(leg).bikeReservation, "not-required");
    mutate(leg); assert.equal(carriageForLeg(leg).bikeReservation, "unknown");
    assert.deepEqual(carriageForLeg(leg), evaluateCarriageForLeg(leg));
  }
});

it("keeps an existing identity when parsed exact-service TripInfo omits TrainNumber", () => {
  const leg = sample(), ref = leg.ojp!;
  // Synthetic partial detail response for the captured exact boarded interval.
  const xml = `<OJP><OJPResponse><ServiceDelivery><OJPTripInfoDelivery><ResponseTimestamp>${captured.checked}</ResponseTimestamp><TripInfoResult>
    <Service><JourneyRef>${ref.journeyRef}</JourneyRef><OperatingDayRef>${ref.operatingDay}</OperatingDayRef><OperatorRef>11</OperatorRef><Mode><PtMode>rail</PtMode></Mode><TrainNumber>903</TrainNumber></Service>
    <OnwardCall><Order>${ref.fromOrder}</Order><StopPointRef>${ref.fromRef}</StopPointRef><StopPointName>${leg.from}</StopPointName><ServiceDeparture><TimetabledTime>${ref.departure}</TimetabledTime></ServiceDeparture></OnwardCall>
    <OnwardCall><Order>${ref.toOrder}</Order><StopPointRef>${ref.toRef}</StopPointRef><StopPointName>${leg.to}</StopPointName><ServiceArrival><TimetabledTime>${ref.arrival}</TimetabledTime></ServiceArrival></OnwardCall>
    </TripInfoResult></OJPTripInfoDelivery></ServiceDelivery></OJPResponse></OJP>`;
  assert.equal(parseOjpDetails(xml, ref).formationReference?.trainNumber, "903");
  const partial = xml.replace("<TrainNumber>903</TrainNumber>", ""), parsed = parseOjpDetails(partial, ref);
  assert.equal(parsed.formationReference, undefined);
  assert.equal(carriageForLeg(applyRealtimeService(leg, parsed)).bikeReservation, "not-required");
  assert.throws(() => parseOjpDetails(partial, { ...ref, journeyRef: "different" }), /mismatch/);
  assert.throws(() => parseOjpDetails(partial, { ...ref, arrival: "2026-11-29T10:53:00.000Z" }), /segment/);
});

it("revokes the generic IC proof on explicit contradictory or malformed partial TripInfo identity", () => {
  const leg = sample(), ref = leg.ojp!;
  const xml = `<OJP><OJPResponse><ServiceDelivery><OJPTripInfoDelivery><ResponseTimestamp>${captured.checked}</ResponseTimestamp><TripInfoResult>
    <Service><JourneyRef>${ref.journeyRef}</JourneyRef><OperatingDayRef>${ref.operatingDay}</OperatingDayRef><OperatorRef>11</OperatorRef><Mode><PtMode>rail</PtMode></Mode><TrainNumber>903</TrainNumber></Service>
    <OnwardCall><Order>${ref.fromOrder}</Order><StopPointRef>${ref.fromRef}</StopPointRef><StopPointName>${leg.from}</StopPointName><ServiceDeparture><TimetabledTime>${ref.departure}</TimetabledTime></ServiceDeparture></OnwardCall>
    <OnwardCall><Order>${ref.toOrder}</Order><StopPointRef>${ref.toRef}</StopPointRef><StopPointName>${leg.to}</StopPointName><ServiceArrival><TimetabledTime>${ref.arrival}</TimetabledTime></ServiceArrival></OnwardCall>
    </TripInfoResult></OJPTripInfoDelivery></ServiceDelivery></OJPResponse></OJP>`;
  const partial = xml.replace("<TrainNumber>903</TrainNumber>", "");
  const contradictions = [
    xml.replace("<PtMode>rail</PtMode>", "<PtMode>bus</PtMode>"),
    xml.replace("<TrainNumber>903</TrainNumber>", "<TrainNumber>999X</TrainNumber>"),
    xml.replace("<TrainNumber>903</TrainNumber>", "<TrainNumber></TrainNumber>"),
    xml.replace("<TrainNumber>903</TrainNumber>", "<TrainNumber>999</TrainNumber>").replace(`<StopPointName>${leg.from}</StopPointName>`, ""),
    xml.replace("<OperatorRef>11</OperatorRef>", "<OperatorRef>801</OperatorRef>"),
    xml.replace("</Service>", "<ProductCategory><ShortName>ICE</ShortName></ProductCategory></Service>"),
    xml.replace("</Mode>", "<ShortName>ICE</ShortName></Mode>"),
    partial.replace(`<StopPointName>${leg.from}</StopPointName>`, "<StopPointName>Other station</StopPointName>"),
  ];
  for (const source of contradictions) {
    const updated = applyRealtimeService(leg, parseOjpDetails(source, ref));
    assert.equal(carriageForLeg(updated).bikeReservation, "unknown");
    const graph = emptyNetwork(); graph.edges.set("train", { id: "train", from: leg.fromId!, to: leg.toId!, leg });
    applyBicycleEvidence(graph, updated, updated.bicycleEvidence!);
    const retained = graph.edges.get("train")!.leg;
    assert.equal(carriageForLeg(retained).bikeReservation, "unknown", "Graph update must not restore revoked identity");
    assert.equal(carriageForLeg(applyRealtimeService(retained, parseOjpDetails(partial, ref))).bikeReservation, "unknown",
      "Later missing identity must not resurrect an earlier exemption");
    const restored = xml.replace("</Service>", "<ProductCategory><ShortName>IC</ShortName></ProductCategory></Service>");
    assert.equal(carriageForLeg(applyRealtimeService(retained, parseOjpDetails(restored, ref))).bikeReservation, "not-required",
      "A new complete consistent proof can restore the exemption");
  }
  for (const omitted of ["<TrainNumber>903</TrainNumber>", "<OperatorRef>11</OperatorRef>", "<Mode><PtMode>rail</PtMode></Mode>", `<StopPointName>${leg.from}</StopPointName>`]) {
    assert.equal(carriageForLeg(applyRealtimeService(leg, parseOjpDetails(xml.replace(omitted, ""), ref))).bikeReservation, "not-required");
  }
});

it("retains a category contradiction until that category is explicitly resolved", () => {
  const raw = sample();
  const conflict = { ...details(raw), serviceIdentity: { category: "ICE" } };
  const changed = applyRealtimeService(raw, conflict);
  assert.equal(carriageForLeg(changed).bikeReservation, "unknown");
  const incomplete = applyRealtimeService(changed, JSON.parse(JSON.stringify(details(raw))));
  assert.equal(incomplete.serviceIdentity?.category, "ICE");
  assert.equal(carriageForLeg(incomplete).bikeReservation, "unknown", "A complete formation reference does not prove the category");
  const graph = emptyNetwork(); graph.edges.set("train", { id: "train", from: raw.fromId!, to: raw.toId!, leg: raw });
  applyBicycleEvidence(graph, incomplete, incomplete.bicycleEvidence!);
  assert.equal(graph.edges.get("train")!.leg.serviceIdentity?.category, "ICE");
  const resolved = applyRealtimeService(incomplete, { ...details(raw), serviceIdentity: { category: "IC" } });
  assert.equal(carriageForLeg(resolved).bikeReservation, "not-required");
});

it("uses accumulated selected-section observations across refreshes and resets for a new selection", () => {
  for (const malformed of [false, true]) {
    const raw = sample(), changed = details(raw);
    if (malformed) { delete changed.formationReference; changed.serviceIdentity = { trainNumber: "999X" }; }
    else changed.formationReference!.trainNumber = "999";
    const omitted = details(raw); delete omitted.formationReference;
    const station = (id: string) => ({ id, name: id, lat: 47, lon: 8, distanceKm: 0, bikeMinutes: 0 });
    const journey: Journey = { id: "selected", startTime: raw.departure!, departure: raw.departure!, arrival: raw.arrival!,
      originStation: station(raw.fromId!), destinationStation: station(raw.toId!), trainMinutes: 74, waitMinutes: 0,
      totalMinutes: 74, changes: 0, services: [raw.service], transitLegs: [raw] };
    let overlays: RealtimePlatforms = new Map();
    for (const incoming of [changed, omitted, omitted]) {
      const updated = applySelectedRealtimeService(raw, JSON.parse(JSON.stringify(incoming)), overlays.get(realtimeKey(raw)));
      overlays = new Map(overlays).set(realtimeKey(raw), { stationArrival: updated.stationArrival, stationDeparture: updated.stationDeparture,
        stopIdentities: updated.stopIdentities, formationReference: updated.formationReference, serviceIdentity: updated.serviceIdentity,
        bicycleEvidence: updated.bicycleEvidence, bicycleAttributes: updated.bicycleAttributes });
      const view = realtimeJourney(journey, new Map(), 3, undefined, overlays, Date.parse(captured.checked)).journey;
      assert.equal(carriageForLeg(view.transitLegs[0]).bikeReservation, "unknown");
    }
    assert.equal(carriageForLeg(raw).bikeReservation, "not-required", "The raw selected snapshot remains immutable");
    assert.equal(carriageForLeg(applySelectedRealtimeService(raw, omitted)).bikeReservation, "not-required", "New selection has no previous-section overlay");
  }
});

it("retains known identity through absent optional details but checks explicit replacements", () => {
  const leg = sample(); assert.equal(carriageForLeg(leg).bikeReservation, "not-required");
  const update = details(leg); delete update.formationReference;
  const refreshed = applyRealtimeService(leg, update);
  assert.deepEqual(refreshed.formationReference, leg.formationReference);
  assert.equal(carriageForLeg(refreshed).bikeReservation, "not-required");
  const changed = details(leg); changed.formationReference!.trainNumber = "999";
  const conflicting = applyRealtimeService(refreshed, changed);
  assert.equal(carriageForLeg(conflicting).bikeReservation, "unknown");
  assert.equal(carriageForLeg(applyRealtimeService(conflicting, update)).bikeReservation, "unknown", "absence cannot restore the earlier identity");
  const restored = applyRealtimeService(conflicting, details(leg));
  assert.equal(carriageForLeg(restored).bikeReservation, "not-required");
  const graph = emptyNetwork(); graph.edges.set("train", { id: "train", from: leg.fromId!, to: leg.toId!, leg });
  applyBicycleEvidence(graph, conflicting, conflicting.bicycleEvidence!);
  assert.equal(carriageForLeg(graph.edges.get("train")!.leg).bikeReservation, "unknown");
});

it("refreshes train identity on published cloned results and invalidates structural routing reuse", () => {
  for (const mutate of [
    (leg: TransitLeg) => { delete leg.formationReference; },
    (leg: TransitLeg) => { leg.ojp!.arrival = "2026-11-29T10:53:00Z"; },
    (leg: TransitLeg) => { leg.ojp!.toOrder = leg.ojp!.fromOrder; },
  ]) {
    const graph = emptyNetwork(), leg = sample();
    graph.edges.set("train", { id: "train", from: leg.fromId!, to: leg.toId!, leg });
    const station = (id: string) => ({ id, name: id, lat: 47, lon: 8, distanceKm: 0, bikeMinutes: 0 });
    const journey: Journey = { id: "fixture", startTime: leg.departure!, departure: leg.departure!, arrival: leg.arrival!,
      originStation: station(leg.fromId!), destinationStation: station(leg.toId!), trainMinutes: 74, waitMinutes: 0,
      totalMinutes: 74, changes: 0, services: [leg.service], transitLegs: [structuredClone(leg)] };
    const solution: Solution = { journeys: [journey], reachable: [], explored: 1, retained: 1, limited: false };
    const session = { network: graph, options: { ...DEFAULT_OPTIONS }, baseline: solution, extended: null };
    const point = { label: "test", lat: 47, lon: 8 };
    const request = { network: graph, options: DEFAULT_OPTIONS, origin: point, destination: point, start: leg.departure!, extended: false };
    const revisions = new RoutingRevisions(), prior = revisions.key(request);
    mutate(leg);
    assert.notEqual(revisions.key(request), prior);
    assert.equal(refreshPublishedRoutingEvidence(session), true);
    assert.equal(carriageForLeg(session.baseline.journeys[0].transitLegs[0]).bikeReservation, "unknown");
    assert.equal(carriageForLeg(journey.transitLegs[0]).bikeReservation, "not-required", "historical cloned result is not mutated");
  }
});
