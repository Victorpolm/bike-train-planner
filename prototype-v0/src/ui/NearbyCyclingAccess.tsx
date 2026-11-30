import type { CyclingFailure } from "../cyclingClient";
import type { Place, Point } from "../routing";

const sameCoordinate = (a: Point, b: Point) => a.lat === b.lat && a.lon === b.lon;
const fixedPoint = (point: Place) => !!(point.bicycleAction || point.bicyclePickup || point.visit);

/** These are alternative endpoints, never completed approaches. Selecting one
 * edits the form explicitly; it does not make the failed journey feasible. */
export default function NearbyCyclingAccess({
  failures,
  origin,
  destination,
  fixedBicycleStart = false,
  disabled = false,
  onChoose,
}: {
  failures: readonly CyclingFailure[];
  origin: Place;
  destination: Place;
  fixedBicycleStart?: boolean;
  disabled?: boolean;
  onChoose: (side: "origin" | "destination", point: Point) => void;
}) {
  const suggestions = (["start", "end"] as const).flatMap((side) => {
    const point = side === "start" ? origin : destination;
    if (fixedPoint(point) || (side === "start" && fixedBicycleStart)) return [];
    const candidates = failures
      .filter((failure) => sameCoordinate(side === "start" ? failure.from : failure.to, point))
      .map((failure) => failure.nearbyAccess?.[side])
      .filter((candidate) => candidate && !sameCoordinate(candidate.point, point));
    const candidate = candidates.sort((a, b) => a!.distanceM - b!.distanceM)[0];
    return candidate ? [{ side, candidate }] : [];
  });
  if (!suggestions.length) return null;
  return (
    <div className="nearby-cycling-access">
      {suggestions.map(({ side, candidate }) => (
        <div key={side}>
          <p>
            A nearby cycling {side === "start" ? "starting" : "finishing"} point was found
            {candidate.name ? ` at ${candidate.name}` : ""}, about{" "}
            {candidate.distanceM < 1000
              ? `${Math.ceil(candidate.distanceM)} m`
              : `${(candidate.distanceM / 1000).toFixed(1)} km`}{" "}
            away. The connection to your requested point could not be verified.
          </p>
          <button
            type="button"
            className="secondary"
            disabled={disabled}
            onClick={() => onChoose(side === "start" ? "origin" : "destination", candidate.point)}
          >
            {side === "start" ? "Use this starting point" : "Use this destination"}
          </button>
        </div>
      ))}
    </div>
  );
}
