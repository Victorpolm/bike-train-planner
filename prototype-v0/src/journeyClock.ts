import { arrivalTime, departureTime } from "./realtime.ts";
import { boardingCheck } from "./transferTimes.ts";
import { requiredVisitLeg } from "./requiredVisits.ts";
import type { Journey, Point, Station, TransitLeg } from "./routing.ts";

const minute = 60_000;
const validTimes = (leg: TransitLeg) => leg.departure && leg.arrival
  && Number.isFinite(+leg.departure) && Number.isFinite(+leg.arrival) && +leg.arrival >= +leg.departure;
// Provider legs, including timetabled walks, retain their published times.
const flexible = (leg: TransitLeg) => !leg.ojp && !leg.fareSources?.length
  && (leg.mode === "bike" || leg.mode === "stop" || leg.mode === "walk" && (!!leg.walkingRoute || !!leg.stationAccess));
function prefixLength(journey: Pick<Journey, "transitLegs">) {
  const index = journey.transitLegs.findIndex(leg => !flexible(leg));
  return index < 0 ? journey.transitLegs.length : index;
}
function shiftPrefix(journey: Journey, count: number, shift: number): Journey {
  if (!shift) return journey;
  const boundary = journey.transitLegs[count]?.departure;
  const legs = journey.transitLegs.map((leg, i) => i < count
    ? { ...leg, departure: new Date(+leg.departure! + shift), arrival: new Date(+leg.arrival! + shift) } : leg);
  return { ...journey, startTime: new Date(+journey.startTime + shift),
    totalMinutes: journey.totalMinutes - shift / minute,
    waitMinutes: Math.max(0, journey.waitMinutes - shift / minute),
    departure: count ? legs[0].departure! : journey.departure,
    transitLegs: legs,
    waypoints: journey.waypoints?.map(visit => boundary && +visit.arrival < +boundary
      ? { ...visit, arrival: new Date(+visit.arrival + shift) } : visit) };
}
function prefixVisitsAllowed(legs: TransitLeg[]) {
  return legs.every(leg => !leg.facilityVisit || !!leg.departure && !!requiredVisitLeg({
    label: leg.facilityVisit.name, lat: leg.facilityVisit.lat, lon: leg.facilityVisit.lon, visit: leg.facilityVisit,
  }, +leg.departure));
}
/** Restore available origin time for an edit to a flexible access section. */
export function earlierJourneyStart(journey: Journey, earliest: Date): Journey {
  if (!Number.isFinite(+earliest) || +earliest >= +journey.startTime) return journey;
  const count = prefixLength(journey);
  if (journey.transitLegs.slice(0, count).some(leg => !validTimes(leg))) return journey;
  const shifted = shiftPrefix(journey, count, +earliest - +journey.startTime);
  return prefixVisitsAllowed(shifted.transitLegs.slice(0, count)) ? shifted : journey;
}
/** Canonical feasible origin departure for this fixed service sequence.
 * Return a copy; preserve fixed service identity, evidence, fares and arrival. */
export function journeyClock(raw: Journey, boardingMinutes = 3) {
  let journey = raw;
  const count = prefixLength(raw), prefix = raw.transitLegs.slice(0, count), anchor = raw.transitLegs[count];
  const originAccessMinutes = raw.originStation.bikeMinutes + (raw.originStation.walkMinutes ?? 0);
  const ready = +((prefix.length ? arrivalTime(prefix.at(-1)!) : null) ?? new Date(+raw.startTime + originAccessMinutes * minute));
  if (anchor && validTimes(anchor) && ["transit", "walk"].includes(anchor.mode)
    && prefix.every(validTimes) && Number.isFinite(ready)) {
    const check = anchor.mode === "transit" ? boardingCheck(prefix, anchor, ready, boardingMinutes,
      raw.originStation.cyclingRoute?.to ?? raw.originStation) : { readyAt: ready };
    const latest = Math.floor((+raw.startTime + +departureTime(anchor)! - check.readyAt) / minute) * minute;
    const shift = Math.max(0, latest - +raw.startTime);
    if (Number.isFinite(shift) && shift > 0) {
      const candidate = shiftPrefix(raw, count, shift), moved = candidate.transitLegs.slice(0, count);
      const movedReady = +((moved.length ? arrivalTime(moved.at(-1)!) : null) ?? new Date(+candidate.startTime + originAccessMinutes * minute));
      const checked = anchor.mode === "transit" ? boardingCheck(moved, anchor, movedReady, boardingMinutes,
        candidate.originStation.cyclingRoute?.to ?? candidate.originStation).readyAt : movedReady;
      // Moving an optional wait home must not move a required visit outside its
      // mapped opening hours. Keep the already feasible departure if it would.
      if (checked <= +departureTime(anchor)! && prefixVisitsAllowed(moved)) journey = candidate;
    }
  }
  const arrival = new Date(+raw.startTime + raw.totalMinutes * minute);
  return { journey, departure: journey.startTime, arrival, journeyMinutes: journey.totalMinutes };
}

export type PrefixOriginClock = { departure: number; anchored: boolean; context: string };
/** Origin-departure resource for a partial search label. Once a fixed service
 * anchors the prefix, later extensions cannot change this value. Unanchored
 * prefixes remain a separate dominance context: their first service can still
 * allow a later departure. Timed facility visits also retain their prefix
 * history until anchoring, since opening hours can limit that future shift. */
export function prefixOriginClock(input: { startedAt: number; time: number; legs: TransitLeg[]; access?: Station },
  boardingMinutes = 3, anchorPoint?: Point): PrefixOriginClock {
  const count = prefixLength({ transitLegs: input.legs }), anchor = input.legs[count];
  if (!anchor) {
    const constrained = input.legs.some(leg => !!leg.facilityVisit);
    const history = constrained ? JSON.stringify(input.legs.map(leg => [leg.mode, leg.fromId, leg.toId,
      leg.departure?.getTime(), leg.arrival?.getTime(), leg.facilityVisit?.id])) : "";
    return { departure: input.startedAt, anchored: false, context: `flexible:${history}` };
  }
  const point = anchorPoint ?? anchor.fromPoint ?? input.legs[count - 1]?.toPoint ?? { lat: 0, lon: 0 };
  const endpoint: Station = { ...point, id: anchor.fromId ?? "", name: anchor.from ?? anchor.fromId ?? "", distanceKm: 0, bikeMinutes: 0, walkMinutes: 0 };
  // Supply every Journey field consumed by journeyClock/shiftPrefix. Display,
  // fare and destination metadata do not participate in prefix retiming.
  const partial: Journey = { id: "", startTime: new Date(input.startedAt), originStation: input.access ?? endpoint,
    destinationStation: endpoint, departure: input.legs[0].departure!, arrival: new Date(input.time),
    trainMinutes: 0, waitMinutes: 0, totalMinutes: (input.time - input.startedAt) / minute,
    changes: 0, services: [], transitLegs: input.legs, legsIncludeEndpoints: !input.access };
  return { departure: +journeyClock(partial, boardingMinutes).departure, anchored: true, context: "anchored" };
}
