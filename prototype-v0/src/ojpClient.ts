import { markRoutingChanged } from "./routingRevision.ts";
import { runtimeCapabilities } from "./capabilities.ts";
import { mergeBicycleHandling } from "./bicycleHandling.ts";
import { mergeBicycleCapacity } from "./bicycleCapacity.ts";
import { mergeAccessRules, mergeTransferRules } from "./transferTimes.ts";
import { normalizeName as normalize } from "./normalization.ts";
import { haversineKm, type TransitLeg } from "./routing.ts";
import type { BicycleEvidence } from "./bicyclePermission.ts";
import { bicyclePermission } from "./bicyclePermission.ts";
import { carriageForLeg, withTripInfoRule } from "./bicycleCarriage.ts";
import { applyRealtimeService } from "./realtimeService.ts";
import type { Network, Stop } from "./model.ts";
import type { OjpConnections, OjpDetails, OjpLeg, OjpQuery, OjpReference, OjpStop } from "./ojp.ts";
import { fetchJson, HttpError } from "./http.ts";

const SOURCE = "https://opentransportdata.swiss/en/cookbook/open-journey-planner-ojp-landing-page/ojptriprequest-2-0/";
export function addOjpConnections(network: Network, data: OjpConnections) {
  const stop = (s: OjpStop): Stop => {
    // Provider centroids can represent different platforms of the same large
    // station. Reuse the discovered station node, retaining OJP's exact service
    // and platform references on the leg. Road connector limits stay unchanged.
    const existing = network.stops.get(s.id) ?? [...network.stops.values()].find(n => normalize(n.name) === normalize(s.name) && haversineKm(n, s) <= .5);
    if (existing) return existing;
    network.stops.set(s.id, s); return s;
  };
  for (const input of data.legs) {
    const from = stop(input.from), to = stop(input.to);
    if (from.id === to.id) continue;
    const leg: TransitLeg = { ...input, from: from.name, to: to.name, fromId: from.id, toId: to.id,
      departure: new Date(input.departure), arrival: new Date(input.arrival),
      fromPoint: from, toPoint: to, geometry: [from, to], ojp: input.reference,
      transferRules: input.transferRules?.map(rule => ({ ...rule, checked: data.checked })),
      accessRules: input.accessRules?.map(rule => ({ ...rule, checked: data.checked })),
      fareSources: data.fareSources?.filter(s => input.fareSourceIds?.includes(s.id)) };
    if (!Number.isFinite(leg.departure!.getTime()) || !Number.isFinite(leg.arrival!.getTime())) continue;
    if (input.rule && input.reference) {
      leg.bicycleEvidence = {
        permission: input.rule.permission, handling: input.rule.handling, capacity: input.rule.capacity, basis: input.rule.basis, formation: input.formation,
        reservationTimetable: input.rule.reservationTimetable,
        fromId: from.id, toId: to.id, departure: input.departure, service: input.service, operator: input.operator,
        source: { title: input.rule.basis === "ojp-filter" ? "OJP bicycle-compatible search" : "OJP dated service conditions", url: SOURCE, checked: data.checked },
        conditions: input.rule.notes, prerequisites: { bikeTicket: "unknown", bikeReservation: input.rule.bikeReservation, reservationUnspecified: input.rule.reservationUnspecified, conditionsChecked: true },
      };
    }
    const id = JSON.stringify(["ojp", input.reference?.journeyRef, input.reference?.operatingDay, from.id, to.id, input.departure, input.arrival]);
    const existing = network.edges.get(id)?.leg;
    leg.transferRules = mergeTransferRules(existing?.transferRules, leg.transferRules);
    leg.accessRules = mergeAccessRules(existing?.accessRules, leg.accessRules);
    if (existing?.fareSources?.length) leg.fareSources = [...new Map(
      [...existing.fareSources, ...(leg.fareSources ?? [])].map(s => [s.id, s])).values()].slice(-16);
    // An unfiltered later query cannot erase a previous dated filter match or ban.
    if (existing?.bicycleEvidence && leg.bicycleEvidence) {
      const old = existing.bicycleEvidence, fresh = leg.bicycleEvidence;
      const permission = old.permission === "prohibited" || fresh.permission === "prohibited" ? "prohibited"
        : old.permission === "allowed" || fresh.permission === "allowed" ? "allowed" : "unknown";
      const previous = old.prerequisites?.bikeReservation ?? "unknown", current = fresh.prerequisites?.bikeReservation ?? "unknown";
      const conditions = [...new Set([...old.conditions, ...fresh.conditions])];
      const conflict = conditions.some(n => /conflicting reservation/i.test(n))
        || previous !== "unknown" && current !== "unknown" && previous !== current;
      if (conflict && !conditions.some(n => /conflicting reservation/i.test(n)))
        conditions.push("The provider gives conflicting reservation conditions. Confirm with the operator before boarding.");
      leg.bicycleEvidence = { ...fresh, permission, conditions, formation: fresh.formation ?? old.formation,
        detailCheck: fresh.detailCheck ?? old.detailCheck, reservationTimetable: fresh.reservationTimetable ?? old.reservationTimetable,
        handling: mergeBicycleHandling(old.handling, fresh.handling),
        capacity: mergeBicycleCapacity(old.capacity, fresh.capacity),
        prerequisites: { ...fresh.prerequisites!, bikeReservation: conflict ? "unknown" : current === "unknown" ? previous : current,
          reservationUnspecified: !conflict && old.prerequisites?.reservationUnspecified !== false && fresh.prerequisites?.reservationUnspecified !== false } };
      if (old.permission === "allowed" && fresh.permission === "unknown"
        || old.permission === "prohibited" && fresh.permission !== "prohibited") {
        leg.bicycleEvidence.basis = old.basis;
        leg.bicycleEvidence.source = old.source;
      }
    }
    network.edges.set(id, { id, from: from.id, to: to.id, leg });
  }
}

export class OjpClient {
  private cache = new Map<string, Promise<OjpConnections | null>>();
  private investigations = new Set<string>();
  private investigationCalls = 0;
  private investigationLimit = 2;
  readonly warnings = new Set<string>();
  private unavailable = false;
  signal: AbortSignal;
  private fetcher: typeof fetch;
  constructor(signal: AbortSignal, fetcher: typeof fetch = fetch) { this.signal = signal; this.fetcher = fetcher; }
  fork(signal: AbortSignal) { return new OjpClient(signal, this.fetcher); }
  private bicycleCandidates(network: Network, preferred?: TransitLeg[]) {
    const rank = preferred && new Map(preferred.filter(leg => leg.ojp).map((leg, index) => [JSON.stringify(tripInfoBody(leg.ojp!)), index]));
    const candidates = [...network.edges.values()].map(edge => edge.leg).filter(leg => leg.ojp
      && (!rank || rank.has(JSON.stringify(tripInfoBody(leg.ojp))))
      && (bicyclePermission(leg) === "uncertain" || bicyclePermission(leg) === "confirmed"
        && (carriageForLeg(leg).bikeReservation === "unknown" || carriageForLeg(leg).generalReservationRule?.basis === "default")));
    // Competitive journey order first, then unresolved access. With no shortlist,
    // retain the original stable graph order used by standalone investigation.
    candidates.sort((a, b) => (rank ? rank.get(JSON.stringify(tripInfoBody(a.ojp!)))! - rank.get(JSON.stringify(tripInfoBody(b.ojp!)))! : 0)
      || Number(bicyclePermission(b) === "uncertain") - Number(bicyclePermission(a) === "uncertain"));
    return candidates;
  }
  setBicycleInvestigationLimit(limit: number) { this.investigationLimit = Math.max(0, Math.min(4, Math.floor(limit))); }
  get remainingBicycleInvestigations() { return Math.max(0, this.investigationLimit - this.investigationCalls); }
  pendingBicycleInvestigations(network: Network, preferred?: TransitLeg[]) {
    return [...new Map(this.bicycleCandidates(network, preferred).filter(leg => !this.investigations.has(JSON.stringify(tripInfoBody(leg.ojp!))))
      .map(leg => [JSON.stringify(tripInfoBody(leg.ojp!)), leg])).values()];
  }
  bicycleInvestigationCost(leg: TransitLeg) { return bicycleSectionQuery(leg) ? 2 : 1; }
  pendingBicycleInvestigationCost(network: Network, preferred?: TransitLeg[]) {
    return this.pendingBicycleInvestigations(network, preferred).reduce((total, leg) => total + this.bicycleInvestigationCost(leg), 0);
  }
  hasBicycleInvestigations(network: Network, preferred?: TransitLeg[]) {
    return this.pendingBicycleInvestigations(network, preferred).some(leg => this.bicycleInvestigationCost(leg) <= this.remainingBicycleInvestigations);
  }
  async investigateBicycles(network: Network, claim: (calls: number) => boolean, preferred?: TransitLeg[], onUpdate?: () => void | boolean | Promise<void | boolean>) {
    // Standalone clients retain two upstream calls; the planner may allow four
    // to complete one leading route. Exact section searches cost two calls
    // (ordinary and bicycle-filtered) within the same allowance.
    for (const candidate of this.bicycleCandidates(network, preferred)) {
      this.signal.throwIfAborted();
      const body = tripInfoBody(candidate.ojp!), key = JSON.stringify(body);
      if (this.investigations.has(key)) continue;
      // Earlier checks can refresh other sections while this shortlist is
      // being consumed. Never overwrite their new bans with an old snapshot.
      const leg = [...network.edges.values()].find(edge => edge.leg.ojp && JSON.stringify(tripInfoBody(edge.leg.ojp)) === key)?.leg ?? candidate;
      if (bicyclePermission(leg) === "prohibited") continue;
      const section = bicycleSectionQuery(leg), calls = this.bicycleInvestigationCost(leg);
      if (this.remainingBicycleInvestigations < calls || !claim(calls)) {
        if (leg.bicycleEvidence && !leg.bicycleEvidence.detailCheck)
          applyBicycleEvidence(network, leg, { ...leg.bicycleEvidence, detailCheck: { status: "budget-exhausted" } });
        continue;
      }
      this.investigations.add(key);
      this.investigationCalls += calls;
      try {
        if (section) {
          // A full-leg bicycle filter says nothing about a different alighting
          // stop. TripInfo may contain no bicycle attributes at all. Ask for the
          // competitive shortened section itself, then accept only its exact
          // dated service; alternative departures never establish permission.
          const data = await fetchJson<OjpConnections>("/api/ojp/connections", this.signal, 12_000, this.fetcher,
            { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(section) });
          this.signal.throwIfAborted();
          if (!Array.isArray(data.legs) || !Number.isFinite(Date.parse(data.checked)) || !Array.isArray(data.warnings))
            throw new Error("Invalid section details");
          data.warnings.forEach(warning => this.warnings.add(warning));
          const matches = data.legs.filter(candidate => sameBicycleSection(leg, candidate) && candidate.rule);
          const current = [...network.edges.values()].find(edge => edge.leg.ojp && JSON.stringify(tripInfoBody(edge.leg.ojp)) === key)?.leg ?? leg;
          if (current.bicycleEvidence && matches.length) {
            let evidence = current.bicycleEvidence;
            for (const candidate of matches) {
              const previousSource = evidence.source;
              evidence = withTripInfoRule(evidence, candidate.rule!, data.checked);
              // The merge retains the old source when its permission wins.
              // Only a new proof receives this section-search provenance.
              if (evidence.source !== previousSource) evidence = { ...evidence, source: { title: evidence.basis === "ojp-filter"
                ? "OJP bicycle-compatible section search" : "OJP dated section conditions", url: SOURCE, checked: data.checked } };
            }
            // Do not import other returned graph edges or fares.
            applyBicycleEvidence(network, current, evidence);
          } else {
            if (current.bicycleEvidence) applyBicycleEvidence(network, current, { ...current.bicycleEvidence,
              detailCheck: { status: "no-match", checked: data.checked } });
            if (bicyclePermission(current) === "uncertain") this.warnings.add(`The exact bicycle search did not verify the selected section of ${leg.service}; bicycle carriage remains unverified.`);
          }
        } else {
          const details = await fetchJson<OjpDetails>("/api/ojp/tripinfo", this.signal, 12_000, this.fetcher,
            { method: "POST", headers: { "Content-Type": "application/json" }, body: key });
          this.signal.throwIfAborted();
          if (!details.rule || !details.checked) throw new Error("Invalid service details");
          const current = [...network.edges.values()].find(edge => edge.leg.ojp && JSON.stringify(tripInfoBody(edge.leg.ojp)) === key)?.leg ?? leg;
          const updated = applyRealtimeService(current, details);
          if (updated.bicycleEvidence) applyBicycleEvidence(network, updated, updated.bicycleEvidence);
        }
      } catch {
        this.signal.throwIfAborted();
        // A concurrent station-pair response may have added a prohibition or
        // stronger requirement while this optional request was in flight.
        const current = [...network.edges.values()].find(edge => edge.leg.ojp && JSON.stringify(tripInfoBody(edge.leg.ojp)) === key)?.leg ?? leg;
        if (current.bicycleEvidence) applyBicycleEvidence(network, current, { ...current.bicycleEvidence,
          detailCheck: { status: "failed", checked: new Date().toISOString() } });
        this.warnings.add(`The detailed bicycle check for ${leg.service} was unavailable; unresolved permission or reservation requirements still need checking.`);
      }
      if (await onUpdate?.() === false) break;
    }
  }
  static async connect(signal: AbortSignal, fetcher: typeof fetch = fetch): Promise<OjpClient | null> {
    signal.throwIfAborted();
    const capabilities = runtimeCapabilities();
    if (capabilities) return capabilities.ojp ? new OjpClient(signal, fetcher) : null;
    // Compatibility for old static pages and explicit isolated client tests.
    try {
      const status = await fetchJson<{ available: boolean }>("/api/ojp/status", signal, 15_000, fetcher);
      if (status.available === true) return new OjpClient(signal, fetcher);
    } catch { signal.throwIfAborted(); }
    return null;
  }
  connections(from: Stop, to: Stop, departure: Date, claim: (calls: number) => boolean, arriveBy = false) {
    // Graph stations also carry road geometry and terrain details. They are not
    // part of an OJP stop reference and can exceed the backend's 8 KiB limit.
    const stop = ({ id, name, lat, lon }: Stop): OjpStop => ({ id, name, lat, lon });
    const body = { from: stop(from), to: stop(to), departure: departure.toISOString(), ...(arriveBy ? { arriveBy: true } : {}) }, key = JSON.stringify(body);
    if (this.cache.has(key)) return this.cache.get(key)!;
    if (this.unavailable || !claim(2)) return Promise.resolve(null);
    const task = (async () => {
      try {
        const data = await fetchJson<OjpConnections>("/api/ojp/connections", this.signal, 35_000, this.fetcher,
          { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
        if (!Array.isArray(data.legs) || !data.checked || !Array.isArray(data.warnings)) throw new Error("Invalid OJP result");
        data.warnings.forEach(w => this.warnings.add(w));
        return data;
      } catch (error) {
        this.signal.throwIfAborted(); this.unavailable = true;
        if (error instanceof HttpError && error.status === 429) this.warnings.add(
          `The journey service is busy. Try again in ${Math.max(1, Math.ceil((error.retryAfterMs ?? 5000) / 1000))} seconds.`);
        else if (error instanceof HttpError && error.status === 504 || error instanceof Error && error.name === "TimeoutError")
          this.warnings.add("The journey service timed out. Please try again shortly.");
        this.warnings.add("Bicycle information could not be checked. The fallback timetable may include services with unknown bicycle permission.");
        return null;
      }
    })();
    this.cache.set(key, task); return task;
  }
}

function bicycleSectionQuery(leg: TransitLeg): OjpQuery | undefined {
  if (!leg.intermediateExit || !leg.ojp || bicyclePermission(leg) !== "uncertain" || !leg.fromId || !leg.toId
    || !leg.from || !leg.to || !leg.fromPoint || !leg.toPoint
    || ![leg.fromPoint.lat, leg.fromPoint.lon, leg.toPoint.lat, leg.toPoint.lon].every(Number.isFinite)) return;
  return { from: { id: leg.fromId, name: leg.from, lat: leg.fromPoint.lat, lon: leg.fromPoint.lon },
    to: { id: leg.toId, name: leg.to, lat: leg.toPoint.lat, lon: leg.toPoint.lon }, departure: leg.ojp.departure };
}

function sameBicycleSection(target: TransitLeg, candidate: OjpLeg) {
  const expected = target.ojp, found = candidate.reference;
  return expected && found && candidate.mode === "transit" && candidate.service === target.service
    && candidate.operator === (target.operator ?? null) && candidate.category === (target.category ?? null)
    && expected.journeyRef === found.journeyRef && expected.operatingDay === found.operatingDay
    && expected.fromRef === found.fromRef && expected.toRef === found.toRef
    && Date.parse(expected.departure) === Date.parse(found.departure) && Date.parse(expected.arrival) === Date.parse(found.arrival)
    && Date.parse(expected.departure) === Date.parse(candidate.departure) && Date.parse(expected.arrival) === Date.parse(candidate.arrival)
    && (expected.fromOrder === undefined || expected.fromOrder === found.fromOrder)
    && (expected.toOrder === undefined || expected.toOrder === found.toOrder);
}

const tripInfoBody = (ref: OjpReference) => ({ journeyRef: ref.journeyRef, operatingDay: ref.operatingDay, fromRef: ref.fromRef, toRef: ref.toRef,
  departure: ref.departure, arrival: ref.arrival });
/** Pending requests do not expire with the result's reuse window. Otherwise a
 * slow 35-second check can be duplicated after 15 seconds, and its later failure
 * can delete the replacement. The response retains its provider timestamps;
 * cache reuse never changes the freshness or authority of bicycle evidence. */
export function createOjpTripInfoChecker(fetcher: typeof fetch = (...args) => fetch(...args), now = Date.now) {
  const results = new Map<string, { expires: number; data: OjpDetails }>();
  const pending = new Map<string, Promise<OjpDetails>>();
  return function check(ref: OjpReference, signal?: AbortSignal): Promise<OjpDetails> {
    if (signal?.aborted) return Promise.reject(signal.reason);
    const key = JSON.stringify(tripInfoBody(ref));
    for (const [oldKey, entry] of results) if (entry.expires <= now()) results.delete(oldKey);
    const cached = results.get(key);
    if (cached) {
      results.delete(key); results.set(key, cached);
      return detailSubscriber(Promise.resolve(cached.data), signal);
    }
    const active = pending.get(key);
    if (active) return detailSubscriber(active, signal);
    // A separate bounded pending registry retains request ownership. Do not
    // evict active work to admit another request that cannot share it.
    if (pending.size >= 64) return Promise.reject(new HttpError(429, "Detail checks are busy.", "5"));
    const promise = fetchJson<OjpDetails>("/api/ojp/tripinfo", undefined, 35_000, fetcher,
      { method: "POST", headers: { "Content-Type": "application/json" }, body: key }).then(data => {
      if (pending.get(key) === promise) {
        results.delete(key); results.set(key, { expires: now() + 15_000, data });
        while (results.size > 64) results.delete(results.keys().next().value!);
      }
      return data;
    }).finally(() => { if (pending.get(key) === promise) pending.delete(key); });
    pending.set(key, promise);
    return detailSubscriber(promise, signal);
  };
}
export const checkOjpTripInfo = createOjpTripInfoChecker();
function detailSubscriber<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    void promise.then(value => { if (!signal.aborted) resolve(value); }, reject)
      .finally(() => signal.removeEventListener("abort", abort));
  });
}

export function applyBicycleEvidence(network: Network, target: TransitLeg, evidence: BicycleEvidence) {
  markRoutingChanged(network);
  for (const edge of network.edges.values()) {
    const leg = edge.leg;
    if (leg.fromId === target.fromId && leg.toId === target.toId && leg.departure?.getTime() === target.departure?.getTime()
      && leg.arrival?.getTime() === target.arrival?.getTime()
      && leg.service === target.service && leg.operator === target.operator && leg.ojp?.journeyRef === target.ojp?.journeyRef
      && leg.ojp?.operatingDay === target.ojp?.operatingDay) edge.leg = { ...leg, bicycleEvidence: evidence,
        stopIdentities: target.stopIdentities ?? leg.stopIdentities,
        formationReference: Object.hasOwn(target, "formationReference") ? target.formationReference : leg.formationReference,
        serviceIdentity: target.serviceIdentity ?? leg.serviceIdentity };
  }
}
