import { departureTiming, arrivalTiming } from "./realtime.ts";
import { carriageForLeg } from "./bicycleCarriage.ts";
import { reservationCoverage, reservationGap } from "./reservationCoverage.ts";
import { fareSummary, type FareProfile } from "./fares.ts";
import type { OnlineFare } from "./onlineFare.ts";
import type { Journey } from "./routing.ts";
import { bicycleOnTransitLeg } from "./bicycleAvailability.ts";

/** Deliberately allowlisted: no retained XML, full geometry, GPS, or saved places. */
export function journeyDataReport(journey: Journey, profile: FareProfile, quote?: OnlineFare, takeBikeOnTransit = true,
  observation = "", actualCyclingMinutes?: number) {
  const fare = fareSummary(journey.transitLegs, profile, quote, takeBikeOnTransit);
  const services = journey.transitLegs.filter(l => l.mode === "transit").map(leg => {
    const rule = carriageForLeg(leg, profile);
    const withBicycle = bicycleOnTransitLeg(leg, takeBikeOnTransit);
    return { service: leg.service, operator: leg.operator, from: leg.from, to: leg.to, fromId: leg.fromId, toId: leg.toId,
      departure: leg.departure?.toISOString(), arrival: leg.arrival?.toISOString(), journeyRef: leg.ojp?.journeyRef,
      operatingDay: leg.ojp?.operatingDay, bicycleOnBoard: withBicycle, permission: withBicycle ? rule.permission : "bicycle-off-transit",
      reservation: withBicycle ? rule.bikeReservation : "not-applicable", reservationGap: withBicycle ? reservationGap(leg, profile) : null,
      detailCheck: rule.evidence?.detailCheck, reservationTimetable: rule.evidence?.reservationTimetable,
      datedEvidence: rule.evidence ? { permission: rule.evidence.permission, basis: rule.evidence.basis,
        source: rule.evidence.source, conditions: [...rule.evidence.conditions],
        bikeTicket: rule.evidence.prerequisites?.bikeTicket, bikeReservation: rule.evidence.prerequisites?.bikeReservation } : null,
      operatorSource: rule.permissionSource, reservationSource: rule.reservationSource, ticketSource:rule.ticketSource,
      arrivalTransfer: leg.stationArrival ? { status: leg.stationArrival.status, feed: leg.stationArrival.feed, reason: leg.stationArrival.reason } : null,
      departureTransfer: leg.stationDeparture ? { status: leg.stationDeparture.status, feed: leg.stationDeparture.feed, reason: leg.stationDeparture.reason } : null,
      realtime: leg.realtime, departureTiming:departureTiming(leg), arrivalTiming:arrivalTiming(leg) };
  });
  const bicycleLegs = journey.transitLegs.filter(leg => bicycleOnTransitLeg(leg, takeBikeOnTransit));
  return { format: "re.route-data-report-v3", reservationCoverage: bicycleLegs.length ? reservationCoverage(bicycleLegs, profile) : null,
    feasibility:journey.realtimeStatus??null, recovery:journey.recovery??null, created: new Date().toISOString(), profile: { ...profile }, takeBikeOnTransit,
    fare: { passenger:fare.passengerPrice, bicycle:fare.bicyclePrice, reservation:fare.reservationPrice, total:fare.totalPrice,
      bikeProduct: fare.bikeProduct, estimated: fare.estimated, published: fare.published, localGuidance:fare.localGuidance, online: quote ?? null }, services,
    cycling: journey.transitLegs.filter(l => l.cyclingRoute).map(l => ({ from: l.from, to: l.to, estimatedMinutes: l.cyclingRoute!.minutes,
      distanceKm: l.cyclingRoute!.distanceKm })),
    operatorQuestions:services.map(s=>({operator:s.operator,service:s.service,from:s.from,to:s.to,departure:s.departure,missing:[...(s.bicycleOnBoard&&s.permission==="uncertain"?["bicycle type/vehicle/segment acceptance"]:[]),...(s.bicycleOnBoard&&s.reservation==="unknown"?["reservation requirement and booking method"]:[]),...(!fare.passengerPrice.known?["passenger class/age/pass/zone price"]:[]),...(s.bicycleOnBoard&&!fare.bicyclePrice.known?["bicycle/trailer fare and pass coverage"]:[])],requestedEvidence:["official URL or machine-readable feed","effective from/through dates","direction, service and vehicle scope","update notification channel","reuse permission"]})),
    observation: observation.slice(0,2000),
    ...(Number.isFinite(actualCyclingMinutes) && actualCyclingMinutes! > 0 && actualCyclingMinutes! <= 1440 ? { actualCyclingMinutes } : {}),
  };
}
