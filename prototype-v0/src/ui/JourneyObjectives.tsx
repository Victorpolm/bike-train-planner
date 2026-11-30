import {
  BOARDING_COMPROMISE,
  JOURNEY_OBJECTIVES,
  objectiveLabels,
  type JourneyObjective,
} from "../journeyObjectives";
import type { TripPreset } from "../tripPresets";
import InlineHelp from "./InlineHelp";

const choiceLabels: Partial<Record<JourneyObjective, string>> = {
  fastest: "Fastest",
  "fewer-reservations": "Fewer reservations",
  cheapest: "Less expensive",
};
const goalHelp: Record<(typeof JOURNEY_OBJECTIVES)[number], string> = {
  fastest:
    "Earliest arrival for Depart after, or latest departure for Arrive by, among the feasible journeys found. Bike only stays available as a separate reference.",
  "fewer-boardings": `Avoiding one boarding is worth up to ${BOARDING_COMPROMISE.minutesPerBoarding} minutes, within the shared time allowance. Equal scores favour the faster journey. Boarding and transfer margins still apply.`,
  "less-traffic":
    "Adds mapped road exposure, road and rail crossings, and riding on exposed tram tracks across every cycling leg. Extra quiet distance does not cancel stressful sections. Crossing and track details may be missing; this is a comfort comparison, not a safety guarantee.",
  "less-effort":
    "Relative planning score: riding minutes + twice walking or pushing minutes + four times carrying minutes. Riding time already accounts for hills and electric assistance. Missing elevation cannot create a low-effort winner. This is a planning proxy, not a calorie estimate.",
  "fewer-reservations":
    "Compares required bicycle bookings when all applicable rules are known. Available bicycle space is not checked.",
  cheapest:
    "Compares complete additional costs using flexible tickets for your traveller profile. Train-specific offers remain visible on each journey. Missing prices cannot win; quotes appear after the route search.",
};

export default function JourneyObjectives({
  value,
  personalized = false,
  preset = personalized ? "personalized" : "commuter",
  disabled,
  onChange,
}: {
  value: readonly JourneyObjective[];
  personalized?: boolean;
  preset?: TripPreset;
  disabled: boolean;
  onChange: (value: JourneyObjective[]) => void;
}) {
  if (preset !== "personalized") return null;
  return (
    <fieldset className="journey-objectives" disabled={disabled}>
      <legend className="preference-heading">
        Optimize
        <InlineHelp
          label="How journey objectives and the time allowance work"
          text="Each selected goal can propose a winner; a journey that wins several goals appears once. Secondary goals share one allowance: up to 25% extra time, capped at 2 hours, compared with the fastest found transit journey. It uses that journey’s actual departure-to-arrival duration, excluding waiting at home. For Depart after, alternatives may arrive that much later; for Arrive by, they may require leaving that much earlier. This also applies when Fastest is not selected. Bike only is always shown separately when a checked path is available. Cycling limits, bicycle locations and carriage rules remain binding. These choices apply to this trip."
        />
      </legend>
      <div className="objective-options">
        {JOURNEY_OBJECTIVES.map((objective) => (
          <div className="objective-choice preference-heading" key={objective}>
            <label className="check-row">
              <input
                type="checkbox"
                checked={value.includes(objective)}
                disabled={disabled || (value.length === 1 && value.includes(objective))}
                onChange={(e) =>
                  onChange(
                    e.target.checked
                      ? [...new Set([...value, objective])]
                      : value.filter((o) => o !== objective),
                  )
                }
              />
              <span>{choiceLabels[objective] ?? objectiveLabels[objective]}</span>
            </label>
            <InlineHelp
              label={`About ${choiceLabels[objective] ?? objectiveLabels[objective]}`}
              text={goalHelp[objective]}
            />
          </div>
        ))}
      </div>
    </fieldset>
  );
}
