import assert from "node:assert/strict";
import { it } from "node:test";
import { execFileSync } from "node:child_process";
import fixture from "./fixtures/provider-reservation-policies-2026-11-10.json" with { type: "json" };
import { publishedBicycleReservation, type ProviderReservationPolicy } from "./providerReservation.ts";
import { carriageForLeg, interpretBicycleAttributes, withTripInfoRule, type CarriageRule } from "./bicycleCarriage.ts";
import { bicycleStatus } from "./bicycleStatus.ts";
import { bicycleLegAllowed } from "./bicyclePermission.ts";
import { reservationCoverage } from "./reservationCoverage.ts";
import type { TransitLeg } from "./routing.ts";

const source = { title: "Reviewed provider policy", url: "https://example.org/provider", checked: fixture.checked };
function leg(patch: Partial<TransitLeg> = {}): TransitLeg {
  return { mode: "transit", from: "Swiss origin", to: "Swiss destination", fromId: "8503000", toId: "8507000",
    departure: new Date("2026-11-10T11:00:00Z"), arrival: new Date("2026-11-10T11:30:00Z"),
    category: "B", service: "B 1", operator: "Unreviewed", departurePlatform: null, arrivalPlatform: null,
    serviceName: null, direction: null, ...patch };
}
function evidence(input: TransitLeg, rule: CarriageRule) {
  input.bicycleEvidence = { permission: rule.permission, basis: rule.basis, conditions: rule.notes,
    fromId: input.fromId!, toId: input.toId!, departure: input.departure!.toISOString(), service: input.service,
    operator: input.operator ?? null, source, prerequisites: { bikeTicket: "unknown", bikeReservation: rule.bikeReservation,
      reservationUnspecified: rule.reservationUnspecified, conditionsChecked: true } };
  return input;
}
const attribute = (text: string, code = "I_note") => ({ text, code, scope: "service" as const });

it("resolves any reviewed policy without an individual requirement, with no operator or mode hard-coding", () => {
  assert.equal(publishedBicycleReservation({ reservation: "unknown", reservationPolicy: "no-individual-requirement", source })?.reservation, "not-required");
  for (const reservationPolicy of [undefined, "unreviewed", "explicit", "calendar-dependent", "service-dependent"] as (ProviderReservationPolicy | undefined)[])
    assert.equal(publishedBicycleReservation({ reservation: "unknown", reservationPolicy, source }), null);
  assert.equal(publishedBicycleReservation(null), null);
  assert.equal(publishedBicycleReservation({ reservation: "required", reservationPolicy: "calendar-dependent", source })?.reservation, "required");
});

for (const row of fixture.cases) it(`applies ${row.operator} ${row.category} policy without a successful timetable reservation lookup`, () => {
  for (const state of ["absent", "empty", "failed", "budget-exhausted", "refresh"] as const) {
    const input = leg(row);
    if (state !== "absent") {
      evidence(input, interpretBicycleAttributes([], true));
      input.bicycleEvidence!.prerequisites!.conditionsChecked = false;
      if (state === "failed" || state === "budget-exhausted") input.bicycleEvidence!.detailCheck = { status: state };
      if (state === "refresh") input.bicycleEvidence = withTripInfoRule(input.bicycleEvidence!, interpretBicycleAttributes([]), fixture.checked);
    }
    const result = carriageForLeg(input);
    assert.equal(result.bikeReservation, "not-required", state);
    assert.equal(result.providerPolicyInference, row.inferred);
    assert.equal(result.capacityAvailability, "unknown");
    assert.equal(result.capacity?.subjectToSpace, true);
    assert.ok(result.reservationSource?.url.startsWith("https://"));
    const status=bicycleStatus(input);
    if(result.permission==="confirmed") {
      assert.equal(status.reservationBasis?.label, "Published rule");
      if (row.inferred) assert.match(status.reservationBasis!.explanation, /specifies no individual bicycle reservation requirement/);
    } else {
      assert.equal(status.reservationBasis,null);
      assert.equal(status.reservationApplicability,"conditional");
      assert.match(status.reservation,/If bicycle carriage is permitted: no reservation required/);
    }
  }
});

it("uses provider rules for a plain unknown while retaining requirements, contradictions and special conditions", () => {
  for (const row of fixture.cases) {
    for (const [attributes, expected] of [
      [[attribute("", "A__VR")], "required"],
      [[attribute("", "A__VR"), attribute("Bicycles: No reservation required")], "unknown"],
      [[attribute("Bicycles: reservation requirement unknown")], "not-required"],
      [[attribute("Bicycles subject to special conditions")], "not-required"],
    ] as const) assert.equal(carriageForLeg(evidence(leg(row), interpretBicycleAttributes([...attributes], true))).bikeReservation, expected, row.operator);
    const banned = evidence(leg(row), interpretBicycleAttributes([attribute("", "A__VN")]));
    assert.equal(carriageForLeg(banned).permission, "prohibited", row.operator);
    assert.equal(bicycleLegAllowed(banned, "include-unknown", "allow-uncertain"), false);
  }
});

it("uses the general default across seasons while retaining identified service-dependent exceptions", () => {
  for (const month of ["06", "11"]) {
    const pag = evidence(leg({ operator: "PAG", departure: new Date(`2026-${month}-10T11:00:00Z`), arrival: new Date(`2026-${month}-10T11:30:00Z`) }), interpretBicycleAttributes([], true));
    assert.equal(carriageForLeg(pag).permission, "confirmed");
    assert.equal(carriageForLeg(pag).bikeReservation, "not-required");
    assert.equal(carriageForLeg(pag).nationalRule, null);
    pag.bicycleEvidence = withTripInfoRule(pag.bicycleEvidence!, interpretBicycleAttributes([attribute("Bicycles: No reservation required")]), fixture.checked);
    assert.equal(carriageForLeg(pag).bikeReservation, "not-required");
  }
  const summerIc = leg({ operator: "SBB", category: "IC", service: "IC5", departure: new Date("2026-06-10T11:00:00Z"), arrival: new Date("2026-06-10T11:30:00Z") });
  assert.equal(carriageForLeg(summerIc).bikeReservation, "required");
  assert.equal(carriageForLeg(leg({ operator: "SBB", category: "IC", service: "IC284" })).bikeReservation, "unknown");
  assert.equal(carriageForLeg(evidence(leg(), interpretBicycleAttributes([], true))).bikeReservation, "not-required");
  assert.equal(carriageForLeg(evidence(leg({ operator: "TRANSN", service: "B 590" }), interpretBicycleAttributes([], true))).bikeReservation, "unknown");
});

it("keeps peak-hour permission, loading restrictions, group guidance and capacity separate", () => {
  assert.equal(carriageForLeg(leg({ operator: "BERNMOBIL", departure: new Date("2026-11-10T06:30:00Z"), arrival: new Date("2026-11-10T06:45:00Z") })).permission, "prohibited");
  for (const patch of [{ operator: "TPF" }, { operator: "TRANSN", service: "B 101" }, { operator: "AAGS", service: "B 504" }, { operator: "ZVB", service: "B 601" }]) {
    const result = carriageForLeg(leg(patch));
    assert.equal(result.permission, "uncertain");
    assert.equal(result.bikeReservation, "not-required");
    assert.equal(result.capacityAvailability, "unknown");
  }
  assert.match(carriageForLeg(leg({ operator: "TPF" })).guidance.join(" "), /Groups of five/);
  assert.match(carriageForLeg(leg({ operator: "SGZ", category: "SHIP" })).guidance.join(" "), /Groups with more than five/);
});

it("keeps foreign and replacement scope unresolved while expired permission does not erase the general reservation default", () => {
  for (const row of fixture.cases.filter(c => c.inferred)) for (const patch of [
    { toId: "8000001" }, { category: "SEV" }, { serviceName: "Replacement bus" },
    { departure: new Date("2027-02-27T11:00:00Z"), arrival: new Date("2027-02-27T11:30:00Z") },
  ]) {
    const result=carriageForLeg(leg({ ...row, ...patch }));
    assert.equal(result.bikeReservation, "departure" in patch ? "not-required" : "unknown", JSON.stringify({ row, patch }));
    if("departure" in patch) assert.equal(result.generalReservationRule?.basis,"default");
  }
});

it("resolves a mixed train, bus, tram, boat and funicular journey using the same policy rule", () => {
  const legs = fixture.cases.filter(c => ["RHB", "VBL", "VBZ", "SGZ", "ZBB"].includes(c.operator)).map(c => leg(c));
  assert.deepEqual(reservationCoverage(legs), { total: 5, required: 0, notRequired: 5, notApplicable: 0, unresolved: 0, gaps: {} });
});

it("preserves exact requirements and resolves RhB policy gaps in the captured Swiss journey replay", () => {
  const replay = JSON.parse(execFileSync(process.execPath, ["scripts/audit-bicycle-reservations.mjs"], {
    cwd: new URL("..", import.meta.url), encoding: "utf8",
  }));
  assert.deepEqual(replay.results.map((row: { total: number; required: number; notRequired: number; unresolved: number }) =>
    [row.total, row.required, row.notRequired, row.unresolved]), [[4, 4, 0, 0], [4, 0, 4, 0], [11, 0, 11, 0]]);
  assert.deepEqual(replay.results[2].remaining.map((row: { operator: string; service: string; reason: string }) =>
    [row.operator, row.service, row.reason]), []);
});
