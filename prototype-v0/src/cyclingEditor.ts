import { boardingCheck } from "./transferTimes.ts";
import { detourStages, type DetourStage } from "./cyclingDetour.ts";
import { cyclingEffort, type CyclingRoute } from "./cycling.ts";
import { cyclingSteps, journeySteps } from "./itinerary.ts";
import { earlierJourneyStart, journeyTiming } from "./journeyTiming.ts";
import { visitHours } from "./facilityHours.ts";
import { bicycleActionLinkChecked, metrics, validateOptions, type Options } from "./model.ts";
import { bicycleStopAction } from "./bicycleAvailability.ts";
import { walkingLimit } from "./walking.ts";
import { haversineKm, type CyclingComparison, type FacilityVisit, type Journey, type Place, type TransitLeg } from "./routing.ts";

export const MAX_SHAPING_POINTS = 6;
export type EditContext = { journey: Journey | null; cycling: CyclingComparison | null; origin: Place; destination: Place; start: Date; options: Options };
export type AppliedCyclingEdit = { journey: Journey | null; cycling: CyclingComparison | null };

function checkedVisits(edit: AppliedCyclingEdit, context: EditContext): AppliedCyclingEdit {
  if (edit.journey?.transitLegs.some(l => l.facilityVisit)) edit.journey = journeyTiming(edit.journey, context.options.boardingMinutes, context.start).journey;
  const steps = edit.journey ? journeySteps(edit.journey, context.origin, context.destination)
    : edit.cycling ? cyclingSteps(edit.cycling, context.origin, context.destination, context.start) : [];
  for (const step of steps) {
    const f = step.leg?.facilityVisit;
    if (f && visitHours(f.openingHours, f.seasonal, step.departure!, step.arrival!).state === "closed")
      throw new Error(`${f.name}: mapped hours do not cover this visit. Choose another stop or journey.`);
  }
  return edit;
}

export async function requestEditedCycling(stage: DetourStage, via: readonly Place[],
  client: { route: (a: Place, b: Place) => Promise<CyclingRoute | null> }, signal: AbortSignal): Promise<CyclingRoute[]> {
  if (via.length > MAX_SHAPING_POINTS || via.some(p => !Number.isFinite(p.lat) || !Number.isFinite(p.lon)
    || Math.abs(p.lat) > 90 || Math.abs(p.lon) > 180)) throw new Error("Choose up to six valid route points.");
  const points = [stage.from, ...via, stage.to], routes: CyclingRoute[] = [];
  for (let i = 1; i < points.length; i++) {
    signal.throwIfAborted();
    const route = await client.route(points[i - 1], points[i]);
    signal.throwIfAborted();
    if (!route || route.blocked) throw new Error(`No usable cycling path was returned for part ${i}. Move or remove that point.`);
    routes.push(route);
  }
  return routes;
}

/** Rebuild only active travel times; public-transport legs retain their exact objects and fare evidence. */
export function applyCyclingEdit(context: EditContext, stage: DetourStage, routes: readonly CyclingRoute[], visit?: FacilityVisit): AppliedCyclingEdit {
  validateOptions(context.options);
  const { journey, cycling, origin, destination, options } = context;
  const start = journey?.startTime ?? cycling?.departure ?? context.start;
  if (visit && (routes.length !== 2 || !Number.isFinite(visit.minutes) || visit.minutes < 0 || visit.minutes > 180
    || !Number.isFinite(visit.lat) || !Number.isFinite(visit.lon) || haversineKm(visit, routes[0].to) > .001))
    throw new Error("Choose a valid facility and a stop duration from 0 to 180 minutes.");
  const current = detourStages(journey, cycling, origin, destination, start).find(s => s.id === stage.id && s.route === stage.route);
  if (!current) throw new Error("The selected journey changed. Reopen the cycling editor.");
  // A suggested later departure must not discard time the user has available
  // at the origin. Rebase only our flexible access prefix before editing; the
  // presentation layer will calculate a new feasible departure afterwards.
  if (journey && journey.transitLegs.some(leg => leg.mode === "transit") && !options.arriveBy && +context.start < +journey.startTime) {
    const earlier = earlierJourneyStart(journey, context.start);
    if (earlier !== journey) {
      const index = detourStages(journey, null, origin, destination, start).findIndex(s => s.id === stage.id);
      const rebased = detourStages(earlier, null, origin, destination, context.start)[index];
      if (!rebased || rebased.route !== stage.route) throw new Error("The selected cycling section changed. Reopen the editor.");
      return applyCyclingEdit({ ...context, journey: earlier }, rebased, routes, visit);
    }
  }
  if (!routes.length || routes.length > MAX_SHAPING_POINTS + 1 || routes.some(r => r.blocked || !Number.isFinite(r.minutes) || r.minutes < 0))
    throw new Error("A complete usable cycling path is required.");
  if (options.cyclingFinished && routes.some(r => r.minutes > 0))
    throw new Error("Cycling has already finished for this journey. Replan to change that restriction.");
  if (routes.reduce((sum, route) => sum + cyclingEffort(route).walk, 0) > walkingLimit(options))
    throw new Error(options.maxWalkingMinutes === "unlimited" ? "The walking/pushing portions exceed the journey time window."
      : "The walking/pushing portions exceed your separate walking allowance.");
  const equal = (a: Place | CyclingRoute["from"], b: Place | CyclingRoute["from"]) => haversineKm(a, b) < .001;
  if (!equal(routes[0].from, stage.from) || !equal(routes.at(-1)!.to, stage.to)
    || routes.slice(1).some((r, i) => !equal(routes[i].to, r.from))) throw new Error("The edited path must keep this section’s endpoints and remain connected.");
  const actionPoints = journey?.waypoints?.map(visit => visit.place).filter(point => bicycleStopAction(point)) ?? [];
  const fixedFrom = actionPoints.find(point => equal(point, stage.from)) ?? stage.from;
  const fixedTo = actionPoints.find(point => equal(point, stage.to)) ?? stage.to;
  if (!bicycleActionLinkChecked(routes[0], fixedFrom, { ...routes[0].to, label: "Route point" })
    || !bicycleActionLinkChecked(routes.at(-1)!, { ...routes.at(-1)!.from, label: "Route point" }, fixedTo))
    throw new Error("The edited path must reach the exact bicycle pickup and leave locations.");

  if (!journey) {
    if (!cycling?.routes) throw new Error("No cycling route is selected.");
    const index = detourStages(null, cycling, origin, destination, start).findIndex(s => s.id === stage.id);
    const updated = [...cycling.routes.slice(0, index), ...routes, ...cycling.routes.slice(index + 1)];
    const stops = (cycling.stops ?? []).map(s => ({ ...s, afterRoute: s.afterRoute >= index ? s.afterRoute + routes.length - 1 : s.afterRoute }));
    if (visit) stops.push({ afterRoute: index, visit });
    stops.sort((a, b) => a.afterRoute - b.afterRoute);
    const riding = updated.reduce((sum, route) => sum + cyclingEffort(route).bike, 0);
    if (riding + 1e-9 < (options.minBikeMinutes ?? 0)) throw new Error(`This edit falls below your ${options.minBikeMinutes}-minute cycling minimum.`);
    if (visit && riding > options.maxBikeMinutes) throw new Error(`This detour exceeds your ${options.maxBikeMinutes}-minute total cycling limit.`);
    const minutes = updated.reduce((sum, route) => sum + route.minutes, 0) + stops.reduce((sum, s) => sum + s.visit.minutes, 0);
    if (minutes > options.horizonMinutes) throw new Error("This edited ride exceeds the journey time window.");
    const departure = options.arriveBy ? new Date(Date.parse(options.arriveBy) - minutes * 60_000) : start;
    if (+departure < +context.start) throw new Error("This edited ride would require leaving before the search time window. Choose a later arrival or a shorter ride.");
    return checkedVisits({ journey: null, cycling: { routes: updated, ...(stops.length ? { stops } : {}), minutes, distanceKm: updated.reduce((sum, r) => sum + r.distanceKm, 0),
      departure, arrival: new Date(+departure + minutes * 60_000), outsideTimeWindow: false } }, context);
  }

  const steps = journeySteps(journey, origin, destination);
  const target = Number(stage.id.slice(0, stage.id.indexOf(":")));
  const firstTransit = steps.findIndex(s => s.mode === "transit");
  const lastTransit = steps.reduce((found, s, i) => s.mode === "transit" ? i : found, -1);
  if (firstTransit >= 0 && routes.some(r => r.minutes > 0) && (options.cyclingPosition === "start-only" && target > firstTransit
    || options.cyclingPosition === "end-only" && target < lastTransit))
    throw new Error("This edit conflicts with where you chose to cycle. Change Preferences and search again.");
  const original = steps[target];
  const cap = original.leg?.cyclingSectionLimit ?? (firstTransit < 0 ? Math.max(options.maxAccessMinutes, options.maxEgressMinutes)
    : target < firstTransit ? options.maxAccessMinutes : target > lastTransit ? options.maxEgressMinutes
    : original.title.includes("intermediate stop") || original.title.includes("destination") ? options.maxEgressMinutes
      : original.title.includes("station") ? options.maxAccessMinutes : options.maxIntermediateMinutes);
  const group = original.leg?.cyclingSectionId ?? stage.id;
  const originalRiding = cyclingEffort(stage.route, stage.originalMinutes).bike;
  const groupMinutes = journey.transitLegs.filter(l => l.mode === "bike" && l.cyclingSectionId === group)
    .reduce((sum, l) => sum + cyclingEffort(l.cyclingRoute, l.departure && l.arrival ? (+l.arrival - +l.departure) / 60_000 : Infinity).bike, 0);
  if ((groupMinutes || originalRiding) - originalRiding + routes.reduce((sum, r) => sum + cyclingEffort(r).bike, 0) > cap)
    throw new Error(`This cycling section exceeds its ${cap}-minute limit. Move or remove a point, or change Preferences and search again.`);

  const legs: TransitLeg[] = [];
  const arrivalByStep = new Map<number, Date>();
  let cursor = +start;
  const plainLeg = (index: number): TransitLeg => {
    const step = steps[index];
    if (step.leg) return step.leg;
    return { mode: step.mode === "wait" ? "walk" : step.mode, from: step.from, to: step.to, departure: step.departure,
      arrival: step.arrival, service: step.title, serviceName: null, direction: null, departurePlatform: null, arrivalPlatform: null,
      cyclingRoute: step.cyclingRoute, geometry: step.cyclingRoute?.points, fromPoint: step.cyclingRoute?.from, toPoint: step.cyclingRoute?.to };
  };
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    if (step.mode === "wait") continue;
    if (!step.departure || !step.arrival || !Number.isFinite(+step.departure) || !Number.isFinite(+step.arrival)
      || +step.arrival < +step.departure || step.mode === "unknown") throw new Error("Some onward times are unknown or invalid; this edit cannot be applied.");
    if (i === target) {
      cursor = +step.departure;
      routes.forEach((route, part) => {
        const previous = plainLeg(i), departure = new Date(cursor);
        cursor += route.minutes * 60_000;
        legs.push({ ...previous, from: part === 0 ? step.from : visit?.name ?? `Route point ${part}`, to: part === routes.length - 1 ? step.to : visit?.name ?? `Route point ${part + 1}`,
          fromId: part === 0 ? previous.fromId : undefined, toId: part === routes.length - 1 ? previous.toId : undefined,
          fromPoint: route.from, toPoint: route.to, departure, arrival: new Date(cursor), movementOffsetMs: undefined, cyclingRoute: route, geometry: route.points,
          cyclingSectionId: group, cyclingSectionLimit: cap });
        if (visit && part === 0) {
          const departure = new Date(cursor); cursor += visit.minutes * 60_000;
          legs.push({ mode: "stop", bicycleWithTraveller: previous.bicycleWithTraveller ?? true,
            facilityVisit: visit, from: visit.name, to: visit.name, fromPoint: visit, toPoint: visit,
            departure, arrival: new Date(cursor), departurePlatform: null, arrivalPlatform: null,
            service: `Stop at ${visit.name}`, serviceName: null, direction: null });
        }
      });
    } else if (i < target || step.mode === "transit") {
      const boarding = i > target && step.mode === "transit" ? boardingCheck(legs, plainLeg(i), cursor, options.boardingMinutes) : null;
      if (boarding && boarding.readyAt > +step.departure)
        throw new Error(`This edit would miss ${step.title}. Shorten the ride or search for different services.`);
      if (boarding?.transferLeg) legs.push(boarding.transferLeg);
      legs.push(plainLeg(i)); cursor = +step.arrival;
    } else {
      const duration = +step.arrival - +step.departure;
      if (duration < 0) throw new Error("Some onward times are invalid.");
      legs.push({ ...plainLeg(i), movementOffsetMs: undefined, departure: new Date(cursor), arrival: new Date(cursor + duration) });
      cursor += duration;
    }
    arrivalByStep.set(i, new Date(cursor));
  }
  const rides = legs.filter(l => l.mode === "transit");
  let effectiveStart = start;
  if (!rides.length && options.arriveBy) {
    // With no fixed service, all movements and stop actions can move together.
    // Preserve each dwell and use the latest departure meeting the deadline.
    const shift = Date.parse(options.arriveBy) - cursor;
    effectiveStart = new Date(+start + shift);
    if (+effectiveStart < +context.start)
      throw new Error("This edited journey would require leaving before the search time window. Choose a later arrival or a shorter ride.");
    for (let i = 0; i < legs.length; i++) legs[i] = { ...legs[i], movementOffsetMs: undefined,
      departure: new Date(+legs[i].departure! + shift), arrival: new Date(+legs[i].arrival! + shift) };
    for (const [index, arrival] of arrivalByStep) arrivalByStep.set(index, new Date(+arrival + shift));
    cursor += shift;
  }
  let previousVisitStep = 0;
  const result: Journey = { ...journey, startTime: effectiveStart, legsIncludeEndpoints: true, transitLegs: legs,
    originStation: { ...journey.originStation, bikeMinutes: 0, walkMinutes: 0, walkingRoute: undefined, distanceKm: 0, cyclingRoute: undefined },
    destinationStation: { ...journey.destinationStation, bikeMinutes: 0, walkMinutes: 0, walkingRoute: undefined, distanceKm: 0, cyclingRoute: undefined },
    departure: legs[0].departure!, arrival: new Date(cursor), totalMinutes: (cursor - +effectiveStart) / 60_000,
    trainMinutes: rides.length ? (+rides.at(-1)!.arrival! - +rides[0].departure!) / 60_000 : 0,
    waitMinutes: legs.reduce((sum, l, i) => sum + Math.max(0, (+l.departure! - +(legs[i - 1]?.arrival ?? effectiveStart)) / 60_000), 0),
    waypoints: journey.waypoints?.map(visit => {
      const index = steps.findIndex((step, i) => i >= previousVisitStep && step.arrival && +step.arrival === +visit.arrival
        && (step.leg?.toPoint || step.cyclingRoute?.to) && equal((step.leg?.toPoint ?? step.cyclingRoute!.to), visit.place));
      const arrival = arrivalByStep.get(index);
      if (!arrival) throw new Error("An intermediate stop could not be preserved.");
      previousVisitStep = index;
      return { ...visit, arrival };
    }) };
  if (metrics(result).bike > options.maxBikeMinutes) throw new Error(`This edit exceeds your ${options.maxBikeMinutes}-minute total cycling limit.`);
  if (metrics(result).bike + 1e-9 < (options.minBikeMinutes ?? 0)) throw new Error(`This edit falls below your ${options.minBikeMinutes}-minute cycling minimum.`);
  if (result.totalMinutes > options.horizonMinutes) throw new Error("This edit exceeds the journey time window.");
  if (options.arriveBy && cursor > Date.parse(options.arriveBy)) throw new Error("This edit would arrive after your chosen arrival time. Shorten the ride or search for different services.");
  return checkedVisits({ journey: result, cycling: null }, context);
}
