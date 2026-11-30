import InlineHelp from "./InlineHelp";
import type { TripPreset } from "../tripPresets";

export default function TripPresetPicker({
  value,
  disabled,
  onChange,
}: {
  value: TripPreset;
  disabled: boolean;
  onChange: (preset: TripPreset) => void;
}) {
  return (
    <div className="trip-preset-module">
      <fieldset className="trip-presets" disabled={disabled}>
        <legend className="preference-heading">
          Trip style
          <InlineHelp
            label="About trip styles"
            text="Commuter compares Fastest and Less effort, with up to 30 minutes cycling, fewer turns and unverified bicycle access included by default. Bikepacking compares Fewer boardings and Relaxed cycling, with no separate cycling cap and verified bicycle access only. Personalized lets you choose the objectives. Adjust trip preferences below; these do not change your saved traveller profile. All secondary goals share the 25% extra-time allowance, capped at 2 hours, relative to the fastest found transit journey."
          />
        </legend>
        <div role="group" aria-label="Trip style">
          {(
            [
              ["commuter", "Commuter", "Fastest & less effort"],
              ["bikepacking", "Bikepacking", "Fewer boardings & relaxed cycling"],
              ["personalized", "Personalized", "Choose your objectives"],
            ] as const
          ).map(([key, label, hint]) => (
            <button
              type="button"
              key={key}
              aria-pressed={value === key}
              onClick={() => onChange(key)}
            >
              <strong>{label}</strong>
              <span>{hint}</span>
            </button>
          ))}
        </div>
      </fieldset>
    </div>
  );
}
