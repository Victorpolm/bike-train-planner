import InlineHelp from "./InlineHelp";
import { CYCLING_TIME_PRESETS, type CyclingAmount } from "../cyclingDuration";

export default function CyclingAmountControl({
  value,
  disabled,
  onChange,
}: {
  value: CyclingAmount;
  disabled: boolean;
  onChange: (value: CyclingAmount) => void;
}) {
  return (
    <fieldset className="cycling-amount" disabled={disabled}>
      <legend className="preference-heading">
        How much cycling
        <InlineHelp
          label="About cycling duration"
          text={
            "Across the whole journey, adding all riding minutes. Walking, pushing, carrying, waiting and facility visits do not count toward the cycling amount. Walking has no separate duration cap; the journey search window still applies." +
            (value.mode === "at-least"
              ? " If no checked journey reaches your minimum, no matching transit alternative is shown."
              : "") +
            (value.mode === "none"
              ? " Shorter and longer rides are eligible, including rides over 150 minutes, within the journey search window."
              : "")
          }
        />
      </legend>
      <div className="cycling-amount-row">
        <select
          aria-label="Cycling duration rule"
          value={value.mode}
          onChange={(e) => onChange({ ...value, mode: e.target.value as CyclingAmount["mode"] })}
        >
          <option value="at-most">At most</option>
          <option value="at-least">At least</option>
          <option value="none">No preference</option>
        </select>
        {value.mode !== "none" && (
          <label className="cycling-duration-value">
            <input
              aria-label="Cycling duration in minutes"
              type="number"
              min="0"
              max="1440"
              step="1"
              required
              value={Number.isFinite(value.minutes) ? value.minutes : ""}
              onChange={(e) => onChange({ ...value, minutes: e.target.valueAsNumber })}
            />
            <span>min</span>
          </label>
        )}
      </div>
      {value.mode !== "none" && (
        <div className="cycling-time-presets" aria-label="Cycling duration presets">
          {CYCLING_TIME_PRESETS.map((minutes) => (
            <button
              key={minutes}
              type="button"
              aria-pressed={value.minutes === minutes}
              onClick={() => onChange({ ...value, minutes })}
            >
              {minutes} min
            </button>
          ))}
        </div>
      )}
    </fieldset>
  );
}
