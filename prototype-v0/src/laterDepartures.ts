import { plan, type Progress, type SearchSession, type SearchUpdate } from "./api.ts";
import { journeyClock } from "./journeyClock.ts";
import type { ModelMode } from "./model.ts";
import type { Journey } from "./routing.ts";

export function firstBoarding(journey: Journey): Date | undefined {
  return journey.transitLegs.find(leg => leg.mode === "transit")?.departure ?? undefined;
}

/** The origin departure shown on the card, with flexible access retimed once. */
export function originDeparture(journey: Journey, boardingMinutes = 3): Date {
  return journeyClock(journey, boardingMinutes).departure;
}

function hasTimedTransport(journey: Journey) {
  const vehicles = journey.transitLegs.filter(leg => leg.mode === "transit");
  return vehicles.length > 0 && vehicles.every(leg => leg.departure && leg.arrival
    && Number.isFinite(+leg.departure) && Number.isFinite(+leg.arrival) && +leg.arrival > +leg.departure);
}

export function laterDepartureStart(journey: Journey, boardingMinutes: number): Date {
  const departure = originDeparture(journey, boardingMinutes);
  if (!hasTimedTransport(journey) || !Number.isFinite(+departure))
    throw new Error("This journey has no usable public-transport departure time.");
  return new Date(+departure + 60_000);
}

/** Keep earlier results in the UI; this page has its own departure and budget. */
export async function laterDepartures(session: SearchSession, journey: Journey, mode: ModelMode,
  signal: AbortSignal, progress: Progress, publish: SearchUpdate = () => {}) {
  const start = laterDepartureStart(journey, session.options.boardingMinutes);
  const after = +originDeparture(journey, session.options.boardingMinutes);
  const filter = (next: SearchSession) => {
    for (const group of [next, next.confirmed, next.allTransit]) for (const solution of [group?.baseline, group?.extended])
      if (solution) solution.journeys = solution.journeys.filter(j => hasTimedTransport(j)
        && +originDeparture(j, next.options.boardingMinutes) > after);
    return next;
  };
  return filter(await plan(session.origin, session.destination, mode, session.options, signal, progress,
    next => publish(filter(next)), { start,
      waypoints: session.waypoints, previous: session }));
}
