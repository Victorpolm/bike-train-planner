import type { HillPreferences } from "../hills";
import InlineHelp from "./InlineHelp";
import {
  BICYCLE_SCOPES,
  bicycleScopeHelp,
  bicycleScopeOptions,
  type BicycleScope,
} from "../bicyclePermission";
import {
  ROUTE_PREFERENCES,
  routePreferenceLabels,
  type RoutePreference,
} from "../cyclingPreferences";
import type { ModelMode, EndpointPreference } from "../model";
import type { CyclingAmount } from "../cyclingDuration";
import CyclingAmountControl from "./CyclingAmountControl";

const scopeLabels: Record<BicycleScope, string> = {
  confirmed: "Verified only",
  "allow-uncertain": "Include unverified",
  "all-transit": "Include prohibited",
};

export default function TripPreferences({
  open,
  onOpenChange,
  disabled,
  mode,
  hasWaypoints,
  bicycleScope,
  routePreference,
  followSignedRoutes,
  onFollowSignedRoutes,
  cyclingAmount,
  takeBikeOnTransit,
  bicycleAtOrigin,
  rainMode,
  onMode,
  onScope,
  onRoute,
  onCyclingAmount,
  onBikeOnTransit,
  onBicycleAtOrigin,
  onRainMode,
  hills,
  onHills,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  disabled: boolean;
  mode: ModelMode;
  hasWaypoints: boolean;
  bicycleScope: BicycleScope;
  routePreference: RoutePreference;
  followSignedRoutes: boolean;
  onFollowSignedRoutes: (enabled: boolean) => void;
  cyclingAmount: CyclingAmount;
  endpoint: EndpointPreference;
  takeBikeOnTransit: boolean;
  bicycleAtOrigin: boolean;
  rainMode: boolean;
  onMode: (mode: ModelMode) => void;
  onScope: (scope: BicycleScope) => void;
  onRoute: (route: RoutePreference) => void;
  onCyclingAmount: (amount: CyclingAmount) => void;
  onEndpoint: (endpoint: EndpointPreference) => void;
  onBikeOnTransit: (enabled: boolean) => void;
  onBicycleAtOrigin: (available: boolean) => void;
  onRainMode: (enabled: boolean) => void;
  hills: HillPreferences;
  climbOptimization: boolean;
  onHills: (hills: HillPreferences) => void;
  onClimbOptimization: (enabled: boolean) => void;
}) {
  return (
    <details
      className="preferences trip-preferences"
      open={open}
      onToggle={(e) => onOpenChange(e.currentTarget.open)}
    >
      <summary>Trip preferences</summary>
      <fieldset className="model-picker" disabled={disabled}>
        <legend className="preference-heading">
          Journey options
          <InlineHelp
            label="What does Extended add?"
            text={
              "Baseline allows cycling at the start and finish, plus ordinary public-transport changes. " +
              "Extended allows up to two cycling connections between services. It can still choose zero " +
              "or one when that gives a better journey. Cycling to the first service and from the last " +
              "service does not count towards this limit. " +
              "Your cycling limits and bicycle-access rules still apply. This does not require a longer " +
              "ride. The two-connection allowance is shared across the whole journey." +
              (hasWaypoints
                ? " Requested intermediate stops can add cycling at stage boundaries in either model. Pickup and parking actions determine where a bicycle is available."
                : "")
            }
          />
        </legend>
        <div className="model-buttons">
          <button
            type="button"
            aria-pressed={mode === "baseline"}
            onClick={() => onMode("baseline")}
          >
            <strong>Baseline</strong>
          </button>
          <button
            type="button"
            aria-pressed={mode === "extended"}
            disabled={!takeBikeOnTransit}
            onClick={() => onMode("extended")}
          >
            <strong>Extended</strong>
          </button>
        </div>
      </fieldset>
      <div className="preference-heading">
        <label className="check-row">
          <input
            type="checkbox"
            id="bicycle-availability"
            disabled={disabled}
            checked={bicycleAtOrigin}
            onChange={(e) => onBicycleAtOrigin(e.target.checked)}
          />
          <span>Bike with me at the start</span>
        </label>
        <InlineHelp
          label="About your starting bicycle"
          text="Bike status stays the same until you choose Pick up a bike or Park a bike at an intermediate stop. The planner chooses where to cycle while a bike is with you, within your cycling limits. An ordinary intermediate stop does not change bike status. You can pick up another bicycle later, including one you keep at your destination."
        />
      </div>
      <div className="preference-heading">
        <label className="check-row">
          <input
            type="checkbox"
            disabled={disabled}
            checked={takeBikeOnTransit}
            onChange={(e) => onBikeOnTransit(e.target.checked)}
          />
          <span>Allow my bicycle on public transport</span>
        </label>
        <InlineHelp
          label="About taking your bicycle on public transport"
          text={
            takeBikeOnTransit
              ? "Bicycle tickets and carriage rules apply only on services where a bike is with you."
              : "Public transport is available only while you have no bike. Add an intermediate stop to park it before boarding, or to pick one up afterwards."
          }
        />
      </div>
      {takeBikeOnTransit && (
        <fieldset className="bicycle-access" disabled={disabled}>
          <legend className="preference-heading">
            Public transport with my bicycle
            <InlineHelp
              label="About bicycle access on public transport"
              text={
                bicycleScopeHelp[bicycleScope] +
                " Applies to trains, buses, trams, boats and other public transport."
              }
            />
          </legend>
          <div className="bicycle-access-options">
            {BICYCLE_SCOPES.map((scope) => (
              <label key={scope} className={bicycleScope === scope ? "selected" : ""}>
                <input
                  type="radio"
                  name="bicycle-access"
                  value={scope}
                  aria-label={`${scopeLabels[scope]} — ${bicycleScopeOptions[scope]}`}
                  checked={bicycleScope === scope}
                  onChange={() => {
                    onScope(scope);
                  }}
                />
                <span>{scopeLabels[scope]}</span>
              </label>
            ))}
          </div>
        </fieldset>
      )}
      <div className="preference-grid">
        <div>
          <div className="cycling-path-heading">
            <div className="preference-heading">
              <label htmlFor="cycling-path-preference">Cycling path</label>
              <InlineHelp
                label="About cycling path preferences"
                text={
                  (routePreference === "simplest"
                    ? "Counts mapped turns, forks and roundabouts. A stairs-free path takes priority within the allowance; ties favour quicker paths. "
                    : routePreference === "lower-stress"
                      ? "Adds mapped road exposure, road and rail crossings, and exposed tram-track riding across all cycling legs. Crossing and track details may be missing. "
                      : "") +
                  "The fastest reference stays visible when selected; one Preferred cycling comparison can use the same allowance. Other selected goals, such as fewer boardings, keep priority."
                }
              />
            </div>
            <div className="preference-heading rain-control">
              <label className="check-row">
                <input
                  type="checkbox"
                  name="rain-mode"
                  checked={rainMode}
                  disabled={disabled}
                  onChange={(e) => onRainMode(e.target.checked)}
                />
                <span>Rain mode</span>
              </label>
              <InlineHelp
                label="About rain mode"
                text="Prefer checked alternatives with less soft, muddy or rough unpaved surface within the journey allowance. Other selected priorities, such as fewer boardings, still come first. Firm gravel and compacted paths remain possible. Uses mapped surfaces, not a weather forecast or a guarantee of current conditions."
              />
            </div>
          </div>
          <select
            id="cycling-path-preference"
            disabled={disabled}
            value={routePreference}
            onChange={(e) => {
              onRoute(e.target.value as RoutePreference);
            }}
          >
            {ROUTE_PREFERENCES.map((p) => (
              <option key={p} value={p}>
                {routePreferenceLabels[p]}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="preference-heading">
        <label className="check-row">
          <input
            type="checkbox"
            checked={followSignedRoutes}
            disabled={disabled}
            onChange={(e) => onFollowSignedRoutes(e.target.checked)}
          />
          <span>Follow signed routes</span>
        </label>
        <InlineHelp
          label="About following signed routes"
          text="Prefers replacing unsigned riding with a longer continuous stretch on a mapped cycling network within the same journey allowance. Easy to follow keeps its turn count and Lower traffic stress keeps its discomfort score. Adding signed kilometres alone does not improve the result. Route numbers can change along a mapped network."
        />
      </div>
      <CyclingAmountControl value={cyclingAmount} disabled={disabled} onChange={onCyclingAmount} />
      <details className="terrain-preference">
        <summary>Terrain preference{hills.mode === "gentler" ? " · gentler slopes" : ""}</summary>
        <fieldset className="terrain-controls" disabled={disabled}>
          <legend className="sr-only">Cycling terrain preference</legend>
          <div className="preference-heading">
            <label className="check-row">
              <input
                type="checkbox"
                checked={hills.mode === "gentler"}
                onChange={(e) =>
                  onHills({
                    ...hills,
                    mode: e.target.checked ? "gentler" : "none",
                    maxUphillPercent:
                      Number.isFinite(hills.maxUphillPercent) &&
                      hills.maxUphillPercent >= 1 &&
                      hills.maxUphillPercent <= 20
                        ? hills.maxUphillPercent
                        : 6,
                    extraMinutes:
                      Number.isInteger(hills.extraMinutes) &&
                      hills.extraMinutes >= 0 &&
                      hills.extraMinutes <= 60
                        ? hills.extraMinutes
                        : 15,
                  })
                }
              />
              <span>Gentler slopes</span>
            </label>
            <InlineHelp
              label="About gentler slopes"
              text="Prefers checked cycling paths with less uphill travel above your chosen percentage, within the shared journey time allowance. 6% means climbing 6 metres over about 100 metres. Your selected goals still determine which complete journeys appear. Elevation is sampled and may miss short ramps, so this preference does not guarantee a maximum gradient."
            />
          </div>
          {hills.mode === "gentler" && (
            <label>
              <span>Prefer to avoid uphill slopes above (%)</span>
              <input
                type="number"
                min="1"
                max="20"
                step="0.5"
                required
                value={Number.isFinite(hills.maxUphillPercent) ? hills.maxUphillPercent : ""}
                onChange={(e) => onHills({ ...hills, maxUphillPercent: e.target.valueAsNumber })}
              />
            </label>
          )}
        </fieldset>
      </details>
    </details>
  );
}
