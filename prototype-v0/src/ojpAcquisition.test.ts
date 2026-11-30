import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { parseOjpConnections, mergeOjpConnections, ojpTripRequest, type OjpLeg } from "./ojp.ts";
import { addOjpConnections, OjpClient } from "./ojpClient.ts";
import { DEFAULT_OPTIONS, emptyNetwork, solve, metrics } from "./model.ts";
import { plan } from "./api.ts";
import { CyclingClient } from "./cyclingClient.ts";
import { cyclingKey, zeroCycling } from "./cycling.ts";
import { resolveOjpQuery, stopReferenceIndex } from "../server/stopIdentity.ts";
import type { TransferData } from "../server/transferFeeds.ts";
import { createOjpHandler } from "../server/ojpHandler.ts";
import { retainedConnections, verifyFareSources } from "../server/retainedFare.ts";
import { retainedFareTrip } from "../server/fareProtocol.ts";

// Synthetic dated service: A → B → C → D. B is a useful early cycling exit;
// C has a stop-scoped bicycle ban. Coordinates deliberately describe a detour.
const checked = "2026-11-30T07:50:00.000Z";
const at = (minute: number) => new Date(Date.parse("2026-11-30T08:00:00Z") + minute * 60_000).toISOString();
const stops = [
  { id: "A", name: "Origin", lat: 47, lon: 8 },
  { id: "B", name: "Useful early exit", lat: 47, lon: 8.1 },
  { id: "C", name: "Restricted intermediate", lat: 47, lon: 8.5 },
  { id: "D", name: "Original alighting", lat: 47, lon: 8.2 },
];
const attribute = (code: string, userText = "") => `<Attribute><Code>${code}</Code><UserText><Text>${userText}</Text></UserText></Attribute>`;
const call = (id: string, order: number, minutes: number, extras = "") => `<StopPointRef>${id}</StopPointRef><StopPointName><Text>${stops.find(s => s.id === id)?.name ?? id}</Text></StopPointName><Order>${order}</Order><ServiceArrival><TimetabledTime>${at(minutes)}</TimetabledTime><EstimatedTime>${at(minutes + 1)}</EstimatedTime></ServiceArrival><ServiceDeparture><TimetabledTime>${at(minutes)}</TimetabledTime><EstimatedTime>${at(minutes + 1)}</EstimatedTime></ServiceDeparture><PlannedQuay><Text>${order}</Text></PlannedQuay><EstimatedQuay><Text>${order + 10}</Text></EstimatedQuay>${extras}`;
function response({ middle = `<LegIntermediate>${call("B", 2, 15)}</LegIntermediate><LegIntermediate>${call("C", 3, 30, attribute("A__VN"))}</LegIntermediate>`, service = attribute("A__VH") + attribute("", "Bicycles: No reservation required"), board = "", alight = "" } = {}) {
  const places = stops.map(s => `<Place><StopPoint><StopPointRef>${s.id}</StopPointRef><StopPointName><Text>${s.name}</Text></StopPointName></StopPoint><GeoPosition><Latitude>${s.lat}</Latitude><Longitude>${s.lon}</Longitude></GeoPosition></Place>`).join("");
  return `<OJP><OJPResponse><ServiceDelivery><OJPTripDelivery><ResponseTimestamp>${checked}</ResponseTimestamp><TripResponseContext><Places>${places}</Places></TripResponseContext><TripResult><Trip><Id>synthetic-early-exit</Id><Leg><Id>1</Id><TimedLeg><LegBoard>${call("A", 1, 5, board)}</LegBoard>${middle}<LegAlight>${call("D", 4, 45, alight)}</LegAlight><Service><JourneyRef>synthetic-dated-service</JourneyRef><OperatingDayRef>2026-11-30</OperatingDayRef><Mode><PtMode>rail</PtMode></Mode><ProductCategory><ShortName>RE</ShortName></ProductCategory><PublicCode>test</PublicCode><PublishedServiceName><Text>RE test</Text></PublishedServiceName><OperatorRef>test-operator</OperatorRef><TrainNumber>1</TrainNumber>${service}</Service></TimedLeg></Leg></Trip></TripResult></OJPTripDelivery></ServiceDelivery></OJPResponse></OJP>`;
}
const exits = (xml = response(), filtered = false) => parseOjpConnections(xml, filtered).filter(l => l.intermediateExit);

it("uses official station aliases and exact platform identities without converting legacy numbers arithmetically", async () => {
  const resolved = await resolveOjpQuery({ from: { id: "8503000", name: "Zürich HB", lat: 47.378, lon: 8.54 },
    to: { id: "ch:1:sloid:7000:1:1", name: "Bern platform 1", lat: 46.949, lon: 7.438 }, departure: at(0) });
  assert.deepEqual(resolved.from.reference, { ref: "ch:1:sloid:3000", kind: "StopPlaceRef" });
  assert.deepEqual(resolved.to.reference, { ref: "ch:1:sloid:7000:1:1", kind: "StopPointRef" });
  const xml = ojpTripRequest(resolved, false, checked);
  assert.match(xml, /<StopPlaceRef>ch:1:sloid:3000<\/StopPlaceRef>/);
  assert.match(xml, /<siri:StopPointRef>ch:1:sloid:7000:1:1<\/siri:StopPointRef>/);
  assert.ok(!xml.includes("<GeoPosition>"));
  const foreign = await resolveOjpQuery({ ...resolved, to: { id: "8029034", name: "Stuttgart Hbf", lat: 48.784, lon: 9.182 } });
  assert.deepEqual(foreign.to.reference, { ref: "8029034", kind: "StopPlaceRef" });
});

it("retains coordinate fallback for missing or conflicting aliases and ignores caller-supplied references", async () => {
  const data = { feed: { source: "official", version: "fixture" }, stops: [
    ["parent-one", "ch:1:sloid:901", "8500001", -1, "", "1"],
    ["p1", "ch:1:sloid:901:1:1", "8500001", 0, "1", ""],
    ["parent-two", "ch:1:sloid:902", "8500002", -1, "", "1"],
  ], rules: [] } as unknown as TransferData;
  assert.deepEqual(stopReferenceIndex(data)("8500001"), { ref: "ch:1:sloid:901", kind: "StopPlaceRef" });
  const conflict = structuredClone(data); conflict.stops[2][2] = "8500001";
  assert.equal(stopReferenceIndex(conflict)("8500001"), undefined);
  const unknown = { ...stops[0], id: "8599999", reference: { ref: "ch:1:sloid:3000", kind: "StopPlaceRef" as const } };
  const query = await resolveOjpQuery({ from: unknown, to: { ...stops[1], id: "map-point" }, departure: at(0), arriveBy: true });
  assert.equal(query.from.reference, undefined); assert.equal(query.to.reference, undefined);
  const xml = ojpTripRequest(query, false, checked);
  assert.equal((xml.match(/<GeoPosition>/g) ?? []).length, 2);
  assert.ok(!xml.includes("ch:1:sloid:3000"));
  assert.ok(!xml.match(/<Origin>[\s\S]*?<\/Origin>/)![0].includes("<DepArrTime>"));
  assert.ok(xml.match(/<Destination>[\s\S]*?<\/Destination>/)![0].includes("<DepArrTime>"));
});

it("separates requests sharing coordinates but identifying different stations and coalesces identical requests", async () => {
  let upstream = 0; const payloads: string[] = [];
  const handler = createOjpHandler(async (_url, init) => { upstream++; payloads.push(String(init?.body)); return new Response(response()); }, 0, 30_000, async () => {});
  const query = (id: string) => new Request("https://app.test/api/ojp/connections", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ from: { id, name: "Selected station", lat: 47, lon: 8 }, to: { id: "8507000", name: "Bern", lat: 46.949, lon: 7.438 }, departure: at(0) }) });
  const results = await Promise.all([handler(query("8503000"), { OJP_API_KEY: "fixture-key" }), handler(query("8507000"), { OJP_API_KEY: "fixture-key" }), handler(query("8503000"), { OJP_API_KEY: "fixture-key" })]);
  assert.ok(results.every(r => r.status === 200)); assert.equal(upstream, 4);
  assert.equal(payloads.filter(s => s.match(/<Origin>[\s\S]*?<\/Origin>/)![0].includes("ch:1:sloid:3000")).length, 2);
  assert.equal(payloads.filter(s => s.match(/<Origin>[\s\S]*?<\/Origin>/)![0].includes("ch:1:sloid:7000")).length, 2);
});

it("does not reuse a client coordinate-fallback result after the same opaque ID moves", async () => {
  let calls = 0, claims = 0;
  const client = new OjpClient(new AbortController().signal, async () => { calls++; return Response.json({ legs: [], checked, warnings: [] }); });
  const claim = (count: number) => { claims += count; return true; };
  await client.connections(stops[0], stops[3], new Date(at(0)), claim);
  await client.connections(stops[0], stops[3], new Date(at(0)), claim);
  await client.connections({ ...stops[0], lon: 8.001 }, stops[3], new Date(at(0)), claim);
  assert.equal(calls, 2); assert.equal(claims, 4);
});

it("retains original legs first and adds exact timed intermediate exits with scoped bicycle rules", () => {
  const legs = parseOjpConnections(response(), false), [full, b, c] = legs;
  assert.equal(legs.length, 3); assert.equal(full.intermediateExit, undefined);
  assert.equal(full.rule!.permission, "prohibited");
  assert.equal(b.to.id, "B"); assert.equal(b.arrival, at(15)); assert.equal(b.reference!.toOrder, 2);
  assert.equal(b.reference!.toRef, "B"); assert.equal(b.reference!.journeyRef, full.reference!.journeyRef);
  assert.equal(b.rule!.permission, "allowed"); assert.equal(c.rule!.permission, "prohibited");
  assert.equal(b.arrivalPlatform, "2"); assert.equal(b.realtime!.arrivalPlatform, "12");
  assert.equal(b.realtime!.estimatedArrival, at(16)); assert.equal(b.realtime!.estimatedDeparture, at(6));
  assert.deepEqual(b.from, full.from); assert.deepEqual(b.to, stops[1]);
  assert.equal(b.fareSourceIds, undefined); assert.equal(b.formation, undefined);
});

it("does not promote a changed exit from a full-journey bicycle filter, but accepts an exact filtered prefix", () => {
  const raw = parseOjpConnections(response({ service: "", middle: `<LegIntermediate>${call("B", 2, 15)}</LegIntermediate>` }), true), prefix = raw.find(l => l.to.id === "B")!;
  assert.equal(raw[0].rule!.permission, "allowed");
  assert.equal(prefix.reference!.bikeFiltered, false); assert.equal(prefix.rule!.permission, "unknown");
  const exact: OjpLeg = { ...prefix, intermediateExit: undefined, reference: { ...prefix.reference!, bikeFiltered: true }, rule: { ...prefix.rule!, permission: "allowed", basis: "ojp-filter" } };
  const merged = mergeOjpConnections([prefix], [exact]);
  assert.equal(merged[0].rule!.permission, "allowed"); assert.equal(merged[0].reference!.bikeFiltered, true);
  const banned = exits(response({ service: attribute("A__VN") }), true)[0];
  assert.equal(mergeOjpConnections([banned], [exact])[0].rule!.permission, "prohibited");
});

it("rejects unavailable exits and departures while permitting alighting at boarding-only restrictions", () => {
  for (const flag of ["NoAlightingAtStop", "NotServicedStop"]) {
    const found = exits(response({ middle: `<LegIntermediate>${call("B", 2, 15, `<${flag}>true</${flag}>`)}</LegIntermediate>` }));
    assert.equal(found.length, 0);
  }
  assert.equal(exits(response({ middle: `<LegIntermediate>${call("B", 2, 15, "<NoBoardingAtStop>true</NoBoardingAtStop>")}</LegIntermediate>` })).length, 1);
  for (const board of ["<NoBoardingAtStop>true</NoBoardingAtStop>", "<NotServicedStop>true</NotServicedStop>"]) assert.equal(exits(response({ board })).length, 0);
  assert.equal(exits(response({ service: "<Cancelled>true</Cancelled>" })).length, 0);
  assert.ok(exits(response({ alight: "<NotServicedStop>true</NotServicedStop>" })).some(l => l.to.id === "B"), "A cancelled later stop does not cancel an earlier valid exit");
});

it("skips malformed calls, preserves repeated-stop visits by time, and does not invent coordinates or same-origin loops", () => {
  for (const middle of [
    `<LegIntermediate>${call("B", 2, 4)}</LegIntermediate>`,
    `<LegIntermediate>${call("B", 2, 46)}</LegIntermediate>`,
    `<LegIntermediate>${call("B", 2, 15).replace(/<ServiceArrival>[\s\S]*?<\/ServiceArrival>/, "")}</LegIntermediate>`,
    `<LegIntermediate>${call("B", 2, 15).replace("<Order>2</Order>", "")}</LegIntermediate>`,
    `<LegIntermediate>${call("missing-place", 2, 15)}</LegIntermediate>`,
    `<LegIntermediate>${call("A", 2, 15)}</LegIntermediate>`,
    `<LegIntermediate>${call("B", 2, 15)}</LegIntermediate><LegIntermediate>${call("C", 2, 20)}</LegIntermediate>`,
  ]) assert.equal(exits(response({ middle })).length, 0);
  const repeated = exits(response({ middle: `<LegIntermediate>${call("B", 2, 15)}</LegIntermediate><LegIntermediate>${call("B", 3, 25)}</LegIntermediate>` }));
  assert.equal(repeated.length, 2); assert.notEqual(repeated[0].arrival, repeated[1].arrival);
  const network = emptyNetwork(); addOjpConnections(network, { legs: repeated, checked, warnings: [] }); assert.equal(network.edges.size, 2);
  const malformedBan = `<LegIntermediate>${call("C", 2, 20, attribute("A__VN")).replace("<Order>2</Order>", "")}</LegIntermediate><LegIntermediate>${call("B", 3, 25)}</LegIntermediate>`;
  assert.equal(exits(response({ middle: malformedBan }))[0].rule!.permission, "prohibited");
});

it("never attaches an original complete-trip fare source to a truncated service section", async () => {
  const data = await retainedConnections(response(), false, "fixture-key");
  assert.equal(data.sources.length, 1); assert.equal(data.legs[0].fareSourceIds?.length, 1);
  const prefix = data.legs.find(l => l.intermediateExit)!;
  assert.equal(prefix.fareSourceIds, undefined);
  const trips = await verifyFareSources(data.sources, "fixture-key");
  assert.equal(retainedFareTrip(trips, [{ from: prefix.from.id, to: prefix.to.id, departure: prefix.departure, arrival: prefix.arrival, journeyRef: prefix.reference!.journeyRef }]), undefined);
});

it("respects interval-scoped bans and does not expand partial provision or reservation exemptions during merge", () => {
  const ordinary = response({ service: "", middle: `<LegIntermediate>${call("B", 2, 15)}</LegIntermediate>` });
  const scoped = (code: string, from: string, to: string, userText = "") => ordinary.replace("</Service></TimedLeg>",
    `</Service><LegAttribute><Code>${code}</Code><UserText><Text>${userText}</Text></UserText><FromStopSeqNumber>${from}</FromStopSeqNumber><ToStopSeqNumber>${to}</ToStopSeqNumber></LegAttribute></TimedLeg>`);
  const banned = parseOjpConnections(scoped("A__VN", "3", "4"), false);
  assert.equal(banned[0].rule!.permission, "prohibited");
  assert.equal(banned[1].rule!.permission, "unknown", "A later scoped ban does not invent a prohibition for the earlier exit");
  const partial = parseOjpConnections(scoped("A__VH", "1", "2"), false);
  assert.equal(partial[0].rule!.permission, "unknown"); assert.equal(partial[1].rule!.permission, "allowed");
  const merged = mergeOjpConnections(partial, partial);
  assert.equal(merged[0].rule!.permission, "unknown"); assert.equal(merged[1].rule!.permission, "allowed");
  const exempt = parseOjpConnections(scoped("", "1", "2", "Bicycles: No reservation required"), false);
  assert.equal(mergeOjpConnections(exempt, exempt)[0].rule!.bikeReservation, "unknown");
  assert.ok(!exempt[0].rule!.notes.includes("No bicycle reservation is required. Carriage is conditional on sufficient space."));
  assert.ok(exempt[0].rule!.notes.some(note => /requirement for the whole section remains unverified/.test(note)));
  assert.ok(!partial[0].rule!.notes.includes("The service indicates bicycle carriage. Bicycle-type restrictions and available space still apply."));
  assert.equal(exempt[1].rule!.bikeReservation, "not-required");
  assert.equal(parseOjpConnections(scoped("A__VN", "bad", "4"), false)[1].rule!.permission, "prohibited");
});

it("replays a real Rapperswil–Rüti early exit through parser, network and solver under the original cycling cap", () => {
  const raw = readFileSync(new URL("./fixtures/ojp-2026-09-24/rail-off.xml", import.meta.url), "utf8");
  const legs = parseOjpConnections(raw, false), prefix = legs.find(l => l.intermediateExit && l.to.name === "Rüti ZH")!;
  assert.ok(prefix);
  const origin = { ...prefix.from, label: prefix.from.name, stopId: prefix.from.id };
  const destination = { lat: prefix.to.lat, lon: prefix.to.lon + .005, label: "Point near Rüti" };
  const options = { ...DEFAULT_OPTIONS, bicycleScope: "allow-uncertain" as const, maxAccessMinutes: 0, maxEgressMinutes: 4, maxBikeMinutes: 4 };
  const before = emptyNetwork(), after = emptyNetwork();
  addOjpConnections(before, { legs: legs.filter(l => !l.intermediateExit), checked, warnings: [] });
  addOjpConnections(after, { legs, checked, warnings: [] });
  const start = new Date(Date.parse(prefix.departure) - 600_000);
  assert.equal(solve(before, origin, destination, start, options, "baseline").journeys.length, 0);
  const found = solve(after, origin, destination, start, options, "baseline").journeys;
  assert.ok(found.some(j => j.transitLegs.some(l => l.ojp?.toRef === prefix.reference!.toRef)));
  assert.ok(found.every(j => metrics(j).bike <= 4));
  assert.equal(prefix.rule!.permission, "unknown", "The regression demonstrates recall, not invented bicycle permission or a road-checked live journey");
});

it("hydrates a newly observed intermediate exit and uses it in an end-to-end checked search", async () => {
  const signal = new AbortController().signal, start = new Date(at(0));
  const from = { label: "Origin point", lat: stops[0].lat, lon: stops[0].lon, stopId: "A" };
  const to = { label: "Destination point", lat: 47, lon: 8.105 };
  const cycling = new CyclingClient(signal), checkedLinks: string[] = [];
  cycling.route = async (a, b) => {
    const minutes = a.id === "B" && b === to ? 3 : a.id === "D" && b === to ? 25 : a === from && b.id === "A" ? 0 : 200;
    const route = { ...zeroCycling(a, b), minutes, ridingSeconds: minutes * 60, distanceKm: minutes / 3,
      points: [{ lat: a.lat, lon: a.lon }, { lat: b.lat, lon: b.lon }] };
    checkedLinks.push(`${a.id ?? a.stopId ?? a.label}:${b.id ?? b.stopId ?? b.label}`);
    cycling.routes.set(cyclingKey(a, b), route); return route;
  };
  const xml = response({ middle: `<LegIntermediate>${call("B", 2, 15)}</LegIntermediate>` });
  let timetableRequests = 0;
  const ojp = new OjpClient(signal, async (_url) => {
    timetableRequests++;
    return Response.json({ legs: parseOjpConnections(xml, false), checked, warnings: [] });
  });
  const session = await plan(from, to, "baseline", { ...DEFAULT_OPTIONS, maxBikeMinutes: 30, maxAccessMinutes: 1, maxEgressMinutes: 30, bicycleScope: "allow-uncertain" }, signal, () => {}, () => {}, {
    start, gapMs: 0, cyclingClient: cycling, cyclingFetcher: async () => Response.json({}, { status: 400 }), ojpClient: ojp,
    fetcher: async input => {
      const url = new URL(String(input));
      const stop = Number(url.searchParams.get("y")) < 8.05 ? stops[0] : stops[3];
      return Response.json({ stations: [{ ...stop, coordinate: { x: stop.lat, y: stop.lon }, icon: "train" }] });
    },
  });
  assert.ok(!session.destinationStations.some(s => s.id === "B"), "B was absent from initial destination discovery");
  assert.ok(checkedLinks.includes("B:Destination point"), "Existing bounded observed-stop refinement checked the new egress");
  assert.ok(session.baseline.journeys.some(j => j.transitLegs.some(l => l.ojp?.toRef === "B")));
  assert.ok(session.baseline.journeys.every(j => metrics(j).bike <= 30));
  assert.ok(timetableRequests <= 4, "Station-pair and request bounds remain bounded");
});
