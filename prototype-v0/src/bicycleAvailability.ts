import type { Place, TransitLeg } from "./routing.ts";

type BicycleAvailability = {
  walkingOnly?: boolean;
  takeBikeOnTransit?: boolean;
  bicycleAtOrigin?: boolean;
  cyclingPosition?: "anywhere" | "start-only" | "end-only";
  bicyclePickup?: Place;
  bicycleCollectedAt?: Place;
};

/** Only an explicitly stored legacy pickup creates an internal collection stop. */
export function requiresBicyclePickup(options: BicycleAvailability) {
  return !options.walkingOnly && !options.bicycleCollectedAt && options.bicyclePickup !== undefined;
}
export const isBicyclePickup = (point: Place) => point.bicyclePickup === true;
export const userWaypoints = (points: readonly Place[]) => points.filter(point => !isBicyclePickup(point));
/** Availability is independent of willingness to ride or take a bike aboard. */
export const hasOriginBicycle = (options: BicycleAvailability) => !options.walkingOnly
  && options.bicycleAtOrigin !== false;

export const bicycleStopAction = (point: Place): "park" | "collect" | undefined =>
  point.bicycleAction ?? (isBicyclePickup(point) ? "collect" : undefined);
export const hasBicycleStopActions = (points: readonly Place[]) => points.some(point => bicycleStopAction(point) !== undefined);
/** A bicycle action belongs to its coordinates, not every entrance sharing a timetable stop ID. */
export function bicycleRoutingPoint(point: Place): Place {
  if (!bicycleStopAction(point)) return point;
  const { stopId: _stopId, id: _id, ...fixed } = point as Place & { id?: string };
  return fixed;
}

/** Possession after each point, including the origin and destination. Actions
 * belong to ordered stops, so their effect never depends on which train wins. */
export function bicyclePossessionAtStages(points: readonly Place[], options: BicycleAvailability): boolean[] {
  let hasBicycle = hasOriginBicycle(options);
  return points.map((point, index) => {
    const action = bicycleStopAction(point);
    if (point.bicycleAction !== undefined && action !== "park" && action !== "collect"
      || point.bicyclePickup !== undefined && typeof point.bicyclePickup !== "boolean"
      || point.bicyclePickup && point.bicycleAction === "park")
      throw new Error("Choose a valid bicycle action at the intermediate stop.");
    if (action) {
      if (index === 0 || index === points.length - 1)
        throw new Error("Bicycle pickup and leave actions belong to intermediate stops, not the start or destination.");
      if (!point.label?.trim() || !Number.isFinite(point.lat) || !Number.isFinite(point.lon)
        || Math.abs(point.lat) > 90 || Math.abs(point.lon) > 180)
        throw new Error("Choose a valid location for the bicycle action.");
      if (options.walkingOnly)
        throw new Error("For a journey with bicycle actions, choose your starting bicycle status instead of a walking-only journey.");
      if (action === "collect" && hasBicycle)
        throw new Error("You already have a bicycle before this pickup. Add a Leave a bike stop first, or start without a bicycle.");
      if (action === "park" && !hasBicycle)
        throw new Error("You do not have a bicycle to leave at this stop. Add a Pick up a bike stop first, or start with a bicycle.");
      hasBicycle = action === "collect";
    }
    return hasBicycle;
  });
}

/** Recorded custody wins; the trip-level choice is only a legacy fallback. */
export const bicycleOnTransitLeg = (leg: TransitLeg, takeBikeOnTransit = true) =>
  leg.mode === "transit" && (leg.bicycleOnBoard ?? takeBikeOnTransit);

export function validateBicyclePickup(options: BicycleAvailability) {
  const pickup = options.bicyclePickup;
  if (pickup !== undefined && (!pickup || typeof pickup.label !== "string" || !pickup.label.trim()
    || !Number.isFinite(pickup.lat) || !Number.isFinite(pickup.lon) || Math.abs(pickup.lat) > 90 || Math.abs(pickup.lon) > 180))
    throw new Error("Choose a valid bicycle pickup location.");
  const collected = options.bicycleCollectedAt;
  if (collected !== undefined && (!collected || options.walkingOnly || typeof collected.label !== "string" || !collected.label.trim()
    || !Number.isFinite(collected.lat) || !Number.isFinite(collected.lon) || Math.abs(collected.lat) > 90 || Math.abs(collected.lon) > 180))
    throw new Error("The bicycle collection record is invalid.");
}

/** This internal last stop does not consume an ordinary intermediate-place slot. */
export function planningWaypoints(points: readonly Place[], options: BicycleAvailability): Place[] {
  validateBicyclePickup(options);
  const ordinary = userWaypoints(points).map(bicycleRoutingPoint);
  if (!requiresBicyclePickup(options)) return ordinary;
  // A stop identifier may alias several station/platform coordinates. The
  // actual bicycle remains at these coordinates, even if the timetable moves.
  const { visit: _visit, stopId: _stopId, bicycleAction: _action, ...pickup } = options.bicyclePickup!;
  return [...ordinary, bicycleRoutingPoint({ ...pickup, bicyclePickup: true, bicycleAction: "collect" })];
}

/** Handling is explicit; no uncalibrated parking/collection duration is invented. */
export function bicycleActionLeg(action: "park" | "collect", point: Place, time: number): TransitLeg {
  return { mode: "stop", bicycleAction: action, bicycleWithTraveller: action === "collect", from: point.label, to: point.label, fromPoint: point, toPoint: point,
    departure: new Date(time), arrival: new Date(time), departurePlatform: null, arrivalPlatform: null,
    service: action === "park" ? "Leave your bicycle at this stop" : "Pick up a bicycle at this stop", serviceName: null, direction: null };
}
