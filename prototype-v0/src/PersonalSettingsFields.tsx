import { useEffect, useId, useRef, useState } from "react";
import { readBicycle, type BicycleProfile } from "./travelProfile";
import { CYCLING_PRESETS, type CyclingPreset } from "./cyclingPace";
import { personalSettings, type PersonalSettings } from "./travellerProfiles";
import {
  bicycleEditorChoice,
  chooseEditorBicycle,
  needsBicycleLength,
  profileEditorDefaults,
  type BicycleEditorChoice,
} from "./profileEditor";
import InlineHelp from "./ui/InlineHelp";

const EMPTY_REGIONAL_PASS = { name: "", operator: "", coverage: "", validThrough: "" };
const BICYCLE_LABELS = {
  ordinary: "Ordinary bicycle",
  child: "Child’s bicycle",
  balance: "Balance bike",
  cargo: "Cargo bicycle",
  tandem: "Tandem",
  recumbent: "Recumbent",
  adaptive: "Adaptive bicycle / tricycle",
} as const;

export default function PersonalSettingsFields({
  value,
  disabled,
  onChange,
}: {
  value: PersonalSettings;
  disabled: boolean;
  onChange: (value: PersonalSettings) => void;
}) {
  const id = useId();
  const bike = readBicycle(value.fare.bicycle);
  const [regionalOpen, setRegionalOpen] = useState(!!value.fare.otherPass);
  const [regionalDraft, setRegionalDraft] = useState(value.fare.otherPass ?? EMPTY_REGIONAL_PASS);
  const valueKey = JSON.stringify(personalSettings(value));
  const observedValue = useRef(valueKey);
  const pendingEditorValue = useRef<string | null>(null);
  useEffect(() => {
    if (observedValue.current === valueKey) return;
    const fromEditor = pendingEditorValue.current === valueKey;
    observedValue.current = valueKey;
    pendingEditorValue.current = null;
    if (!fromEditor) {
      // Restoring a saved journey can change settings without changing the active profile.
      setRegionalOpen(!!value.fare.otherPass);
      setRegionalDraft(value.fare.otherPass ?? EMPTY_REGIONAL_PASS);
    }
  }, [valueKey, value.fare.otherPass]);
  const regionalPass = value.fare.otherPass ?? regionalDraft;
  const change = (next: PersonalSettings) => {
    const edited = profileEditorDefaults(next);
    pendingEditorValue.current = JSON.stringify(personalSettings(edited));
    onChange(edited);
  };
  const fare = (patch: Partial<PersonalSettings["fare"]>) =>
    change({ ...value, fare: { ...value.fare, ...patch } });
  const bicycle = (patch: Partial<BicycleProfile>) => fare({ bicycle: { ...bike, ...patch } });
  const child = value.age !== null && value.age < 16;
  const specialLength = needsBicycleLength(bike);
  const passChoice = regionalOpen
    ? value.fare.passenger === "full"
      ? "regional"
      : `${value.fare.passenger}-regional`
    : value.fare.passenger;
  const passValidity = [
    value.fare.passValidFrom && `Passenger card valid from ${value.fare.passValidFrom}.`,
    value.fare.passValidThrough && `Passenger card valid through ${value.fare.passValidThrough}.`,
    value.fare.bikePassValidThrough &&
      `Bicycle pass valid through ${value.fare.bikePassValidThrough}.`,
    value.fare.otherPass?.validThrough &&
      `Regional pass valid through ${value.fare.otherPass.validThrough}.`,
  ]
    .filter(Boolean)
    .join(" ");
  const bicycleHelp = [
    "Ordinary bicycles use the standard dimensions. Enter dimensions for a special bicycle or trailer. Folding-bike exceptions are not included in route or price checks.",
    "By default you load and stow an unpacked bicycle yourself. Special bicycles, trailers and S-pedelecs still need operator checks; their cycling routes are not independently verified.",
    bike.carriage === "bagged" && "Your saved wheel-removed bicycle-bag configuration is retained.",
    !bike.selfLoading && "Your saved requirement for loading assistance is retained.",
    bike.kind === "other" && "Your saved bicycle type is unverified. Choose its type to update it.",
  ]
    .filter(Boolean)
    .join(" ");
  function updateRegional(patch: Partial<typeof EMPTY_REGIONAL_PASS>) {
    const next = { ...regionalPass, ...patch };
    setRegionalDraft(next);
    fare({ otherPass: next });
  }
  return (
    <div className="personal-fields">
      <div className="preference-grid">
        <div className="profile-field">
          <div className="field-heading">
            <label htmlFor={`${id}-pace`}>Riding profile</label>
            <InlineHelp
              label="About riding pace"
              text="Your pace is for flat ground. Journey estimates adjust for hills and electric assistance, but not wind, traffic or battery range. You can enter a custom speed."
            />
          </div>
          <select
            id={`${id}-pace`}
            disabled={disabled}
            value={value.ridingPreset}
            onChange={(e) => {
              const ridingPreset = e.target.value as CyclingPreset;
              const { flatSpeedKmh, electricAssist } = CYCLING_PRESETS[ridingPreset];
              change({ ...value, ridingPreset, pace: { flatSpeedKmh, electricAssist } });
            }}
          >
            <option value="custom" disabled>
              Custom pace
            </option>
            {Object.entries(CYCLING_PRESETS).map(([key, p]) => (
              <option key={key} value={key}>
                {p.label} · {p.flatSpeedKmh} km/h
              </option>
            ))}
          </select>
        </div>
        <label>
          <span>Flat-ground speed · km/h</span>
          <input
            type="number"
            min="8"
            max="35"
            step="0.5"
            required
            disabled={disabled}
            value={Number.isNaN(value.pace.flatSpeedKmh) ? "" : value.pace.flatSpeedKmh}
            onChange={(e) =>
              change({
                ...value,
                ridingPreset: "custom",
                pace: { ...value.pace, flatSpeedKmh: e.target.valueAsNumber },
              })
            }
          />
        </label>
        <div className="profile-field">
          <div className="field-heading">
            <label htmlFor={`${id}-age`}>Age · optional</label>
            <InlineHelp
              label="About age and profile defaults"
              text="Enter age on the travel date. Blank age uses 30. New profiles use one traveller, an ordinary bicycle, second class and no pass. A child fare is not discounted twice by a Half Fare card."
            />
          </div>
          <input
            id={`${id}-age`}
            type="number"
            min="0"
            max="120"
            step="1"
            disabled={disabled}
            value={value.age === null || Number.isNaN(value.age) ? "" : value.age}
            onChange={(e) =>
              change({ ...value, age: e.target.value === "" ? null : e.target.valueAsNumber })
            }
          />
        </div>
        <div className="profile-field">
          <div className="field-heading">
            <label htmlFor={`${id}-bicycle`}>Bicycle type</label>
            <InlineHelp label="About bicycle transport checks" text={bicycleHelp} />
          </div>
          <select
            id={`${id}-bicycle`}
            disabled={disabled}
            value={bicycleEditorChoice(bike)}
            onChange={(e) =>
              fare({ bicycle: chooseEditorBicycle(bike, e.target.value as BicycleEditorChoice) })
            }
          >
            {Object.entries(BICYCLE_LABELS).map(([kind, label]) => (
              <option key={kind} value={kind}>
                {label}
              </option>
            ))}
            <option value="with-trailer">Bicycle with trailer</option>
            {bike.kind === "other" && bike.trailer === "none" && (
              <option value="other" disabled>
                Saved type · choose a bicycle
              </option>
            )}
          </select>
        </div>
        {bike.trailer !== "none" && (
          <label>
            <span>Bicycle frame</span>
            <select
              disabled={disabled}
              value={bike.kind}
              onChange={(e) =>
                bicycle({ kind: e.target.value as BicycleProfile["kind"], lengthCm: null })
              }
            >
              {Object.entries(BICYCLE_LABELS)
                .filter(([kind]) => kind !== "child" && kind !== "balance")
                .map(([kind, label]) => (
                  <option key={kind} value={kind}>
                    {label}
                  </option>
                ))}
              {["child", "balance", "other"].includes(bike.kind) && (
                <option value={bike.kind} disabled>
                  Saved frame · choose a bicycle
                </option>
              )}
            </select>
          </label>
        )}
        <label>
          <span>Bicycle motor</span>
          <select
            disabled={disabled}
            value={bike.drive}
            onChange={(e) => bicycle({ drive: e.target.value as BicycleProfile["drive"] })}
          >
            <option value="pedal">Pedal bicycle</option>
            <option value="assist25">Electric assist · up to 25 km/h</option>
            <option value="speed45">S-pedelec · up to 45 km/h</option>
            {bike.drive === "other" && (
              <option value="other" disabled>
                Saved motor · choose a category
              </option>
            )}
          </select>
        </label>
        {specialLength && (
          <label>
            <span>Bicycle length · cm</span>
            <input
              type="number"
              min="30"
              max="600"
              disabled={disabled}
              value={bike.lengthCm ?? ""}
              placeholder="Needed for transport checks"
              onChange={(e) =>
                bicycle({ lengthCm: e.target.value === "" ? null : e.target.valueAsNumber })
              }
            />
          </label>
        )}
        {bike.trailer !== "none" && (
          <>
            <label>
              <span>Trailer when boarding</span>
              <select
                disabled={disabled}
                value={bike.trailer}
                onChange={(e) => bicycle({ trailer: e.target.value as BicycleProfile["trailer"] })}
              >
                <option value="detached">Detached from bicycle</option>
                <option value="attached">Attached to bicycle</option>
              </select>
            </label>
            <label>
              <span>Trailer width · cm</span>
              <input
                type="number"
                min="10"
                max="300"
                disabled={disabled}
                value={bike.trailerWidthCm ?? ""}
                onChange={(e) =>
                  bicycle({ trailerWidthCm: e.target.value === "" ? null : e.target.valueAsNumber })
                }
              />
            </label>
          </>
        )}
      </div>
      <label className="check-row">
        <input
          type="checkbox"
          disabled={disabled}
          checked={value.pace.electricAssist}
          onChange={(e) =>
            change({
              ...value,
              ridingPreset: "custom",
              pace: { ...value.pace, electricAssist: e.target.checked },
            })
          }
        />
        Electric assistance for riding estimates
      </label>
      <div className="profile-section-heading">
        <h4>Pass cards &amp; tickets</h4>
        <InlineHelp
          label="About pass cards and tickets"
          text={[
            "Select only passes you already hold. A pass does not guarantee bicycle space or a reservation. Regional-pass coverage is unverified and never makes a journey free automatically. Existing validity dates remain part of the fare checks.",
            passValidity,
            value.fare.organizedGroup
              ? "Your saved organized-group status is retained; separate fare conditions apply."
              : "The default is an individual journey.",
          ]
            .filter(Boolean)
            .join(" ")}
        />
      </div>
      <div className="preference-grid">
        <label>
          <span>Pass card</span>
          <select
            disabled={disabled}
            value={passChoice}
            onChange={(e) => {
              const choice = e.target.value;
              const withRegional = choice.endsWith("regional");
              const passenger = choice.startsWith("half-fare")
                ? "half-fare"
                : choice.startsWith("ga")
                  ? "ga"
                  : "full";
              setRegionalOpen(withRegional);
              if (!withRegional) setRegionalDraft(EMPTY_REGIONAL_PASS);
              fare({ passenger, otherPass: withRegional ? regionalPass : undefined });
            }}
          >
            <option value="full">No pass · full fare</option>
            <option value="half-fare">Half Fare · Halbtax</option>
            <option value="ga">GA Travelcard</option>
            <option value="regional">Regional passenger pass</option>
            <option value="half-fare-regional">Half Fare + regional pass</option>
            <option value="ga-regional">GA + regional pass</option>
          </select>
        </label>
        <label>
          <span>Travel class</span>
          <select
            disabled={disabled}
            value={value.fare.travelClass ?? "second"}
            onChange={(e) => fare({ travelClass: e.target.value as "second" | "first" })}
          >
            <option value="second">Second class</option>
            <option value="first">First class</option>
          </select>
        </label>
        {value.fare.passenger === "ga" && (
          <label>
            <span>GA class</span>
            <select
              disabled={disabled}
              value={value.fare.gaClass ?? "second"}
              onChange={(e) => fare({ gaClass: e.target.value as "second" | "first" })}
            >
              <option value="second">Second-class GA</option>
              <option value="first">First-class GA</option>
            </select>
          </label>
        )}
        {child && (
          <>
            <label>
              <span>Child pass card</span>
              <select
                disabled={disabled}
                value={value.fare.childCard ?? "none"}
                onChange={(e) =>
                  fare({ childCard: e.target.value as PersonalSettings["fare"]["childCard"] })
                }
              >
                <option value="none">No child pass</option>
                <option value="junior">Junior Travelcard</option>
                <option value="co-travel">Children’s Co-Travelcard</option>
                <option value="child-ga">Child GA / GA Familia Child</option>
              </select>
            </label>
            <div className="profile-field">
              <div className="field-heading">
                <label htmlFor={`${id}-companion`}>Travelling with</label>
                <InlineHelp
                  label="About child companion conditions"
                  text="An accompanying adult must be at least 16 and hold a valid ticket. Junior and Co-Travelcards require the qualifying parent or named companion in the same class. Co-Travelcards allow at most four accompanied children. No concession is assumed without your selection."
                />
              </div>
              <select
                id={`${id}-companion`}
                disabled={disabled}
                value={
                  value.fare.accompaniedBy16Plus
                    ? value.fare.qualifyingCompanion
                      ? "qualifying"
                      : "adult"
                    : "none"
                }
                onChange={(e) =>
                  fare({
                    accompaniedBy16Plus: e.target.value !== "none",
                    qualifyingCompanion: e.target.value === "qualifying",
                  })
                }
              >
                <option value="none">No qualifying adult</option>
                <option value="adult">Ticketed adult · 16+</option>
                <option value="qualifying">Qualifying parent / named companion</option>
              </select>
            </div>
          </>
        )}
        {regionalOpen && (
          <>
            <label>
              <span>Regional pass name</span>
              <input
                disabled={disabled}
                value={regionalPass.name}
                maxLength={80}
                onChange={(e) => updateRegional({ name: e.target.value })}
              />
            </label>
            <label>
              <span>Pass operator / network</span>
              <input
                disabled={disabled}
                value={regionalPass.operator}
                maxLength={80}
                onChange={(e) => updateRegional({ operator: e.target.value })}
              />
            </label>
            <label>
              <span>Pass coverage / zones</span>
              <input
                disabled={disabled}
                value={regionalPass.coverage}
                maxLength={200}
                onChange={(e) => updateRegional({ coverage: e.target.value })}
              />
            </label>
          </>
        )}
        <label>
          <span>Bicycle pass</span>
          <select
            disabled={disabled}
            value={value.fare.annualBikePass ? "annual" : (value.fare.existingBikePass ?? "none")}
            onChange={(e) =>
              fare({
                annualBikePass: e.target.value === "annual",
                existingBikePass:
                  e.target.value === "annual"
                    ? "none"
                    : (e.target.value as PersonalSettings["fare"]["existingBikePass"]),
              })
            }
          >
            <option value="none">No bicycle pass</option>
            <option value="annual">Annual bicycle pass</option>
            <option value="day">Bicycle Day Pass</option>
            <option value="multi-day">Validated Multi Day Bike Pass</option>
            <option value="mobility">Mobility-impaired bicycle pass</option>
          </select>
        </label>
        {!value.fare.annualBikePass &&
          ["day", "multi-day"].includes(value.fare.existingBikePass ?? "none") && (
            <label>
              <span>Bicycle pass date</span>
              <input
                type="date"
                disabled={disabled}
                value={value.fare.bikePassDate ?? ""}
                onChange={(e) => fare({ bikePassDate: e.target.value })}
              />
            </label>
          )}
      </div>
    </div>
  );
}
