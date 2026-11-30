import PlaceInput, { type PlaceValue } from "../PlaceInput";
import { MAX_WAYPOINTS } from "../places";
import type { WaypointInput } from "../waypointInputs";
import InlineHelp from "./InlineHelp";

export default function RouteFields({
  from,
  to,
  vias,
  disabled,
  notice,
  onFrom,
  onTo,
  onVia,
  onBicycleAction,
  onReverse,
  onAdd,
  onRemove,
  onMove,
  currentLocation,
}: {
  from: PlaceValue;
  to: PlaceValue;
  vias: WaypointInput[];
  disabled: boolean;
  notice: string;
  onFrom: (value: PlaceValue) => void;
  onTo: (value: PlaceValue) => void;
  onVia: (id: string, value: PlaceValue) => void;
  onBicycleAction: (id: string, action: WaypointInput["bicycleAction"]) => void;
  onReverse: () => void;
  onAdd: () => void;
  onRemove: (id: string) => void;
  onMove: (index: number, delta: number) => void;
  currentLocation: { onClick: () => void; loading: boolean; notice: string };
}) {
  return (
    <div className="route-fields">
      <div className="place-inputs">
        <PlaceInput
          label="From"
          value={from}
          disabled={disabled}
          onChange={onFrom}
          locationAction={currentLocation}
        />
        <button
          type="button"
          className="reverse-route"
          aria-label="Reverse route"
          title="Reverse route"
          disabled={disabled}
          onClick={onReverse}
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            aria-hidden="true"
          >
            <path d="M7 4v16m-4-4 4 4 4-4M17 20V4m-4 4 4-4 4 4" />
          </svg>
        </button>
        {vias.map((input, index) => (
          <div className="waypoint-row" key={input.id}>
            <PlaceInput
              label={`Intermediate stop ${index + 1}`}
              value={input.value}
              disabled={disabled}
              onChange={(value) => onVia(input.id, value)}
            />
            <div className="waypoint-actions">
              <button
                type="button"
                disabled={disabled || index === 0}
                aria-label={`Move intermediate stop ${index + 1} up`}
                onClick={() => onMove(index, -1)}
              >
                ↑
              </button>
              <button
                type="button"
                disabled={disabled || index === vias.length - 1}
                aria-label={`Move intermediate stop ${index + 1} down`}
                onClick={() => onMove(index, 1)}
              >
                ↓
              </button>
              <button
                type="button"
                disabled={disabled}
                aria-label={`Remove intermediate stop ${index + 1}`}
                onClick={() => onRemove(input.id)}
              >
                Remove
              </button>
            </div>
            <label className="waypoint-bicycle-action">
              <span>Bike at this stop</span>
              <select
                aria-label={`Bike action at intermediate stop ${index + 1}`}
                disabled={disabled}
                value={input.bicycleAction ?? ""}
                onChange={(event) =>
                  onBicycleAction(
                    input.id,
                    event.target.value === "park" || event.target.value === "collect"
                      ? event.target.value
                      : undefined,
                  )
                }
              >
                <option value="">Keep current status</option>
                <option value="collect">Pick up a bike</option>
                <option value="park">Park a bike</option>
              </select>
            </label>
          </div>
        ))}
        <div className="location-actions preference-heading">
          <button type="button" disabled={disabled || vias.length >= MAX_WAYPOINTS} onClick={onAdd}>
            + Intermediate stop · pick up or park a bike
          </button>
          <InlineHelp
            label="About intermediate stops and bicycle changes"
            text={`Add up to ${MAX_WAYPOINTS} stops, visited in this order. Each stop can be an ordinary visit, a bicycle pickup or a place to park your bike. Bike status stays the same until you explicitly change it. Cycling and boarding limits apply to the whole journey. No stopover time is added.`}
          />
        </div>
        <PlaceInput
          label="To"
          value={to}
          disabled={disabled}
          onChange={onTo}
          labelHelp={
            <InlineHelp
              label="How to choose places on the map"
              text="Click or tap a point on the map, then choose Start here, Finish here or Add intermediate stop. You can drag existing pins to move them. On a small screen, open the Map tab. Keyboard users can focus the map and press Enter to choose its centre."
            />
          }
        />
      </div>
      {notice && (
        <p className="point-notice" role="status">
          {notice}
        </p>
      )}
    </div>
  );
}
