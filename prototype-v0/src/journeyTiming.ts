import { arrivalTime, departureTime } from "./realtime.ts";
import { metrics } from "./model.ts";
import { journeyClock } from "./journeyClock.ts";
import type { Journey, TransitLeg } from "./routing.ts";
export { earlierJourneyStart } from "./journeyClock.ts";

const minute = 60_000;
const validTimes = (leg: TransitLeg) => leg.departure && leg.arrival
  && Number.isFinite(+leg.departure) && Number.isFinite(+leg.arrival) && +leg.arrival >= +leg.departure;
export function journeyTiming(raw: Journey, boardingMinutes = 3, requestedStart = raw.startTime) {
  const { journey, arrival } = journeyClock(raw, boardingMinutes);
  const m = metrics(journey);
  const transitMinutes = journey.transitLegs.filter(l => l.mode === "transit").reduce((sum, l) => sum
    + (validTimes(l) ? (+arrivalTime(l)! - +departureTime(l)!) / minute : 0), 0);
  const stopMinutes = journey.transitLegs.filter(l => l.mode === "stop").reduce((sum, l) => sum
    + (validTimes(l) ? (+arrivalTime(l)! - +departureTime(l)!) / minute : 0), 0);
  return { journey, departure: journey.startTime, arrival, journeyMinutes: journey.totalMinutes,
    beforeDepartureMinutes: Math.max(0, (+journey.startTime - +requestedStart) / minute),
    elapsedMinutes: (+arrival - +requestedStart) / minute, cyclingMinutes: m.bike, walkingMinutes: m.walk,
    transitMinutes, stopMinutes, connectionMinutes: Math.max(0, journey.totalMinutes - m.active - transitMinutes - stopMinutes) };
}

export type JourneyTiming = ReturnType<typeof journeyTiming>;
