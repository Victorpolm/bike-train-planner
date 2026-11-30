import { requiredVisitLeg, validateRequiredStops } from "./requiredVisits.ts";
import { bicycleActionLeg, bicyclePossessionAtStages, bicycleRoutingPoint, bicycleStopAction, hasBicycleStopActions, hasOriginBicycle, requiresBicyclePickup } from "./bicycleAvailability.ts";
import { arrivalTime, departureTime, moveAfter } from "./realtime.ts";
import { cyclingDurationFits, cyclingMinimumResource } from "./cyclingDuration.ts";
import { boardingCheck, transferContextKey } from "./transferTimes.ts";
import { addClimb, climbVector, emptyClimb, hillSearch, routeClimb, type Climb } from "./hills.ts";
import { arrivalDepartureSeeds, atEndpoint, bicycleActionLinkChecked, cyclingChoices, cyclingPathKey, cyclingTransferLimit, dominates, journeyLegAllowed, validateOptions, type Edge, type ModelMode, type Network, type Options, type Solution, type Stop } from "./model.ts";
import { type Journey, type Place, type TransitLeg } from "./routing.ts";
import { samePlace, cyclingEffort, cyclingFits, type CyclingRoute } from "./cycling.ts";
import { cachedWalking, walkingLimit, walkingLeg } from "./walking.ts";
import { farePathKey, objectiveResources, wantsObjective } from "./journeyObjectives.ts";
import { prefixOriginClock, type PrefixOriginClock } from "./journeyClock.ts";

type State = {
  originClock?: PrefixOriginClock;
  startedAt: number;
  climb: Climb;
  stop: string; stage: number; time: number; bike: number; walk: number; boardings: number;
  extraTransfers: number; stageHasTransit: boolean; needsTransit: boolean; endCycling: boolean;
  hasBicycle: boolean;
  accessActive: number; egressActive: number; legs: TransitLeg[];
  visits: { place: Place; arrival: Date }[]; alive: boolean;
};
export type WaypointSolution = Solution & { stageArrivals: number[]; stageArrivalsByMode: { bike: number; walk: number }[];
  transferExits: { stop: string; stage: number; time: number; bike: number; boardings: number; middle: number }[] };
const pointId = (index: number) => `requested-point:${index}`;

// Ordered stopovers are separate stages, but time, cycling and boarding budgets
// belong to the whole journey. Keep all nondominated states across stage changes;
// choosing only the fastest first stage can hide a viable onward connection.
export function solveWaypoints(network: Network, points: Place[], start: Date, options: Options,
  mode: ModelMode, labelLimit = 50_000): WaypointSolution {
  validateOptions(options);
  validateRequiredStops(points.slice(1, -1));
  if (points.length < 2 || !Number.isFinite(start.getTime())) throw new Error("A route needs a start, finish and valid departure time.");
  const possession = bicyclePossessionAtStages(points, options), hasActions = hasBicycleStopActions(points);
  points = points.map(bicycleRoutingPoint);
  const pickupRequired = requiresBicyclePickup(options), pickupIndex = points.findIndex(p => p.bicyclePickup);
  if (pickupRequired && (pickupIndex < 1
    || points[pickupIndex].lat !== options.bicyclePickup!.lat || points[pickupIndex].lon !== options.bicyclePickup!.lon)
    || !pickupRequired && pickupIndex >= 0 && options.bicycleCollectedAt)
    throw new Error("The journey must collect your bicycle at its specified location before using it.");
  const horizon = options.arriveBy ? Date.parse(options.arriveBy) : start.getTime() + options.horizonMinutes * 60_000;
  const transferLimit = cyclingTransferLimit(options, mode);
  const outgoing = new Map<string, Edge[]>();
  const vehicleTimes = new Map<TransitLeg, { departure: number; arrival: number }>();
  const transferSensitive = [...network.edges.values()].some(e => e.leg.transferRules?.length || e.leg.stationArrival?.id || e.leg.stationDeparture?.id);
  for (const edge of network.edges.values()) {
    const leg = edge.leg;
    if (!leg.departure || !leg.arrival || !Number.isFinite(leg.departure.getTime()) || !Number.isFinite(leg.arrival.getTime())
      || arrivalTime(leg)! < departureTime(leg)! || !["transit", "walk"].includes(leg.mode)
      // Preserve passenger-only services until the actual possession state is known.
      || !journeyLegAllowed(leg, options, false)
      || !network.stops.has(edge.from) || !network.stops.has(edge.to)) continue;
    if (leg.mode === "transit") vehicleTimes.set(leg, { departure: +departureTime(leg)!, arrival: +arrivalTime(leg)! });
    outgoing.set(edge.from, [...outgoing.get(edge.from) ?? [], edge]);
  }
  const boardingStops = [...network.stops.values()].filter(stop => outgoing.get(stop.id)?.some(edge => edge.leg.mode === "transit"));
  const accessStops = [...network.stops.values()].filter(stop => outgoing.has(stop.id));
  const buckets = new Map<string, State[]>(), queue: State[] = [];
  const stageArrivals = points.map(() => Infinity);
  const stageArrivalsByMode = points.map(() => ({ bike: Infinity, walk: Infinity }));
  let limited = false, explored = 0;
  const computeVector = (s: State) => [s.time, -s.originClock!.departure, s.bike, s.bike + s.walk, s.boardings, s.accessActive, s.egressActive,
      ...cyclingMinimumResource(s.bike, options),
      ...objectiveResources(s.legs, options), ...(hillSearch(options) ? climbVector(s.climb, options.hills?.mode === "gentler") : [])];
  const vectors = new WeakMap<State, number[]>();
  const vector = (s: State) => {
    let value = vectors.get(s);
    if (!value) { value = computeVector(s); vectors.set(s, value); }
    return value;
  };
  const add = (state: State) => {
    if (state.time > horizon || state.bike > options.maxBikeMinutes || state.boardings > options.maxBoardings) return;
    if (!state.originClock?.anchored) {
      const firstRide = state.legs.find(leg => leg.mode === "transit");
      state.originClock = prefixOriginClock(state, options.boardingMinutes, firstRide?.fromId ? network.stops.get(firstRide.fromId) : undefined);
    }
    const key = `${state.stop}|${state.stage}|${state.extraTransfers}|${state.stageHasTransit}|${state.needsTransit}|${state.boardings > 0}|${state.endCycling}|${state.hasBicycle}|${state.originClock.context}|${transferSensitive ? transferContextKey(state.legs) : ""}|${farePathKey(state.legs, options)}`;
    const bucket = buckets.get(key) ?? [];

    const values = vector(state);
    if (bucket.some(s => vector(s).every((v, i) => v <= values[i]))) return;
    if (queue.length >= labelLimit) { limited = true; return; }
    for (const previous of bucket) if (dominates(values, vector(previous))) previous.alive = false;
    buckets.set(key, [...bucket.filter(s => s.alive), state]); queue.push(state);
    if (state.stop === pointId(state.stage)) {
      stageArrivals[state.stage] = Math.min(stageArrivals[state.stage], state.time);
      const mode = walking(state) ? "walk" : "bike";
      stageArrivalsByMode[state.stage][mode] = Math.min(stageArrivalsByMode[state.stage][mode], state.time);
      if (state.hasBicycle && !state.endCycling && options.cyclingPosition === "end-only")
        stageArrivalsByMode[state.stage].walk = Math.min(stageArrivalsByMode[state.stage].walk, state.time);
    }
  };
  const walking = (state: State) => {
    if (options.walkingOnly || options.cyclingFinished || !state.hasBicycle) return true;
    return options.cyclingPosition === "start-only" && state.boardings > 0
      || options.cyclingPosition === "end-only" && state.boardings === 0;
  };
  const linkChoices = (state: State, from: Place | Stop, to: Place | Stop, asWalk = walking(state)): { minutes: number; route?: CyclingRoute }[] => {
    if (!asWalk) return cyclingChoices(network, from, to, options.cyclingPace)
      .filter(link => bicycleActionLinkChecked(link.route, from, to));
    const route = cachedWalking(network.walking, from, to);
    const checked = route && bicycleActionLinkChecked(route, from, to);
    return [{ minutes: checked ? route.minutes : Infinity }];
  };
  const linkFits = (state: State, link: { minutes: number; route?: CyclingRoute }, cap: number, asWalk = walking(state)) => asWalk
    ? link.minutes <= walkingLimit(options)
    : cyclingFits(link.route, cap, walkingLimit(options), link.minutes);
  const cycle = (state: State, from: Place | Stop, to: Place | Stop, id: string, minutes: number, service: string, route?: CyclingRoute, asWalk = walking(state)): State | null => {
    if (!Number.isFinite(minutes) || !asWalk && (!state.hasBicycle || options.cyclingFinished)) return null;
    if (asWalk) {
      const route = cachedWalking(network.walking, from, to);
      if (!route || minutes > walkingLimit(options)) return null;
      const leg = { ...walkingLeg(route, state.time, from, to), fromId: state.stop, toId: id,
        service: service.replace(/^Cycle/, "Walk"), bicycleWithTraveller: state.hasBicycle };
      return { ...state, stop: id, time: +leg.arrival!, walk: state.walk + minutes,
        accessActive: state.accessActive + (state.boardings === 0 ? minutes : 0), egressActive: state.egressActive + minutes,
        legs: [...state.legs, leg], alive: true };
    }
    const arrival = state.time + minutes * 60_000;
    const name = (place: Place | Stop) => "label" in place ? place.label : place.name;
    const leg: TransitLeg = { mode: "bike", bicycleWithTraveller: true, from: name(from), to: name(to), fromId: state.stop, toId: id,
      fromPoint: from, toPoint: to, departure: new Date(state.time), arrival: new Date(arrival),
      departurePlatform: null, arrivalPlatform: null, service, serviceName: null, direction: null,
      cyclingRoute: route, geometry: route?.points };
    return { ...state, stop: id, time: arrival, bike: state.bike + cyclingEffort(leg.cyclingRoute, minutes).bike, walk: state.walk + cyclingEffort(leg.cyclingRoute, minutes).walk,
      climb: addClimb(state.climb, routeClimb(leg.cyclingRoute, minutes, options.hills?.maxUphillPercent)),
      endCycling: state.endCycling || options.cyclingPosition === "end-only" && cyclingEffort(route, minutes).bike > 0,
      accessActive: state.accessActive + (state.boardings === 0 ? minutes : 0), egressActive: state.egressActive + minutes,
      legs: [...state.legs, leg], alive: true };
  };
  const visitNext = (state: State, from: Place | Stop, maxMinutes: number) => {
    const next = points[state.stage + 1];
    const stage = state.stage + 1;
    for (const link of linkChoices(state, from, next)) {
      if (!linkFits(state, link, maxMinutes)) continue;
      const advanced = cycle(state, from, next, pointId(stage), link.minutes,
        stage === points.length - 1 ? "Cycle to your destination" : `Cycle to intermediate stop ${stage}`, link.route);
      if (!advanced) continue;
      const visit = next.visit ? requiredVisitLeg(next, advanced.time) : null;
      if (next.visit && !visit) continue;
      const time = visit ? +visit.arrival! : advanced.time;
      const action = bicycleStopAction(next), actionLeg = action ? bicycleActionLeg(action, next, time) : null;
      add({ ...advanced, time, legs: [...advanced.legs, ...visit ? [{ ...visit, bicycleWithTraveller: advanced.hasBicycle }] : [], ...actionLeg ? [actionLeg] : []],
        hasBicycle: possession[stage],
        stage, stageHasTransit: false, needsTransit: false,
        visits: stage === points.length - 1 ? state.visits : [...state.visits, { place: next, arrival: new Date(time) }] });
    }
  };
  for (const startedAt of options.arriveBy ? arrivalDepartureSeeds(network, points, start, options) : [+start])
    add({ startedAt, climb: emptyClimb(), stop: pointId(0), stage: 0, time: startedAt, bike: 0, walk: 0, boardings: 0,
    extraTransfers: 0, stageHasTransit: false, needsTransit: false, endCycling: false, hasBicycle: hasOriginBicycle(options), accessActive: 0, egressActive: 0,
    legs: [], visits: [], alive: true });
  for (let index = 0; index < queue.length; index++) {
    const current = queue[index];
    if (!current.alive || current.stage === points.length - 1) continue;
    explored++;
    if (current.stop === pointId(current.stage)) {
      const from = points[current.stage];
      visitNext(current, from, Math.max(options.maxAccessMinutes, options.maxEgressMinutes));
      const accessWalking = walking(current) || options.cyclingPosition === "end-only";
      for (const stop of accessStops) {
        for (const link of linkChoices(current, from, stop, accessWalking)) {
          const accessMinutes = link.minutes;
          if (linkFits(current, link, options.maxAccessMinutes, accessWalking)) {
            const next = cycle(current, from, stop, stop.id, accessMinutes, "Cycle to the station", link.route, accessWalking);
            if (next) add({ ...next,
              needsTransit: current.needsTransit || !accessWalking && !next.endCycling && (accessMinutes > 0 || current.boardings === 0) });
          } else if (current.boardings > 0 && !current.needsTransit && current.extraTransfers < transferLimit
            && current.boardings < options.maxBoardings && accessMinutes > 0 && linkFits(current, link, options.maxIntermediateMinutes)
            && outgoing.get(stop.id)?.some(edge => edge.leg.mode === "transit")) {
            const next = cycle(current, from, stop, stop.id, accessMinutes, "Cycle between stops", link.route);
            if (next) add({ ...next, extraTransfers: current.extraTransfers + 1, needsTransit: true });
          }
        }
      }
      continue;
    }
    const from = network.stops.get(current.stop)!;
    for (const original of outgoing.get(current.stop) ?? []) {
      const vehicle = vehicleTimes.get(original.leg);
      if (vehicle && (vehicle.departure < current.time || vehicle.arrival > horizon || current.boardings >= options.maxBoardings)) continue;
      const edge = { ...original, leg: moveAfter(original.leg, current.time) };
      const departure = vehicle?.departure ?? +departureTime(edge.leg)!, arrival = vehicle?.arrival ?? +arrivalTime(edge.leg)!;
      if (departure < current.time || arrival > horizon) continue;
      if (wantsObjective(options, "cheapest") && current.legs.some(leg => leg.mode === edge.leg.mode
        && leg.fromId === edge.leg.fromId && leg.toId === edge.leg.toId && leg.service === edge.leg.service
        && leg.operator === edge.leg.operator && leg.departure?.getTime() === edge.leg.departure?.getTime()
        && leg.arrival?.getTime() === edge.leg.arrival?.getTime())) continue;
      const ride = edge.leg.mode === "transit";
      if (ride && current.endCycling) continue;
      const carries = current.hasBicycle;
      if (ride && !journeyLegAllowed(edge.leg, options, carries)) continue;
      const boarding = ride ? boardingCheck(current.legs, edge.leg, current.time, options.boardingMinutes, from) : null;
      if (departure < (boarding?.readyAt ?? current.time)) continue;
      const walk = ride ? (boarding?.transferLeg ? (+boarding.transferLeg.arrival! - +boarding.transferLeg.departure!) / 60_000 : 0) : (+arrivalTime(edge.leg)! - +departureTime(edge.leg)!) / 60_000;
      add({ ...current, stop: edge.to, time: arrival, boardings: current.boardings + Number(ride),
        walk: current.walk + walk, accessActive: current.accessActive + (current.boardings === 0 ? walk : 0),
        egressActive: ride ? 0 : current.egressActive + walk, stageHasTransit: ride || current.stageHasTransit,
        needsTransit: ride ? false : current.needsTransit, legs: [...current.legs,
          ...(boarding?.transferLeg ? [{ ...boarding.transferLeg, bicycleWithTraveller: carries }] : []),
          { ...edge.leg, ...ride ? { bicycleOnBoard: carries } : {}, bicycleWithTraveller: carries }], alive: true });
    }
    if (!current.boardings || current.needsTransit) continue;
    visitNext(current, from, options.maxEgressMinutes);
    if (walking(current) || current.extraTransfers >= transferLimit || current.boardings >= options.maxBoardings) continue;
    for (const to of boardingStops) {
      for (const link of linkChoices(current, from, to)) {
        const minutes = link.minutes;
        if (to.id === from.id || minutes <= 0 || !linkFits(current, link, options.maxIntermediateMinutes)) continue;
        const next = cycle(current, from, to, to.id, minutes, "Cycle between stops", link.route);
        if (next) add({ ...next, extraTransfers: current.extraTransfers + 1, needsTransit: true });
      }
    }
  }

  const alive = [...buckets.values()].flat().filter(s => s.alive);
  const journeys: Journey[] = alive.filter(s => s.stage === points.length - 1
    && (s.boardings > 0 || hasActions || options.cyclingFinished) && cyclingDurationFits(s.bike, options)).map(state => {
    const rides = state.legs.filter(leg => leg.mode === "transit"), first = rides[0], last = rides.at(-1);
    const endpoint = (point: Place, id: string) => ({ id, name: point.label, lat: point.lat, lon: point.lon });
    const originStation = { ...atEndpoint(first ? network.stops.get(first.fromId!)! : endpoint(points[0], pointId(0)), points[0]), bikeMinutes: 0, walkMinutes: 0, walkingRoute: undefined, cyclingRoute: undefined, distanceKm: 0 };
    const destinationStation = { ...atEndpoint(last ? network.stops.get(last.toId!)! : endpoint(points.at(-1)!, pointId(points.length - 1)), points.at(-1)!), bikeMinutes: 0, walkMinutes: 0, walkingRoute: undefined, cyclingRoute: undefined, distanceKm: 0 };
    return { id: JSON.stringify([points.map(p => [p.lat, p.lon, bicycleStopAction(p)]), state.legs.map(l => [l.mode, l.fromId, l.toId, l.departure, l.arrival, l.service, l.operator, l.category, l.bicycleOnBoard, l.bicycleWithTraveller, l.bicycleAction, cyclingPathKey(l.cyclingRoute)])]),
      startTime: new Date(state.startedAt), originStation, destinationStation, departure: departureTime(state.legs[0])!, arrival: new Date(state.time),
      trainMinutes: first && last ? (+arrivalTime(last)! - +departureTime(first)!) / 60_000 : 0,
      waitMinutes: state.legs.reduce((sum, leg, index) => sum + Math.max(0,
        (+departureTime(leg)! - (index ? +arrivalTime(state.legs[index - 1])! : state.startedAt)) / 60_000), 0),
      totalMinutes: (state.time - state.startedAt) / 60_000, changes: Math.max(0, state.boardings - 1),
      services: [...new Set(rides.map(leg => leg.service))], transitLegs: state.legs,
      legsIncludeEndpoints: true, waypoints: state.visits };
  });
  const transferExits = alive.filter(s => s.stage < points.length - 1 && s.boardings > 0 && !s.needsTransit && !s.endCycling && !walking(s))
    .flatMap(s => {
      const stop = network.stops.get(s.stop) ?? (s.stop === pointId(s.stage)
        ? [...network.stops.values()].find(stop => samePlace(stop, points[s.stage])) : undefined);
      return stop ? [{ stop: stop.id, stage: s.stage, time: s.time, bike: s.bike, boardings: s.boardings, middle: s.extraTransfers }] : [];
    });
  return { journeys, reachable: [], stageArrivals, stageArrivalsByMode, transferExits, explored, retained: alive.length, limited };
}
