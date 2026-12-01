import type { PersonalSettings } from "./travellerProfiles.ts";
import { readBicycle, type BicycleProfile } from "./travelProfile.ts";

/** Defaults for controls omitted from the lean editor; entered facts and entitlements survive. */
export function profileEditorDefaults(value: PersonalSettings): PersonalSettings {
  return {
    ...value,
    fare: {
      ...value.fare,
      organizedGroup: value.fare.organizedGroup ?? false,
      bicycle: readBicycle(value.fare.bicycle),
    },
  };
}

export type BicycleEditorChoice = Exclude<BicycleProfile["kind"], "folding"> | "with-trailer";

export function bicycleEditorChoice(bike: BicycleProfile): BicycleEditorChoice {
  return bike.trailer !== "none" ? "with-trailer" : bike.kind === "folding" ? "ordinary" : bike.kind;
}

/** The trailer choice is an editor presentation, not an additional routing bicycle type. */
export function chooseEditorBicycle(bike: BicycleProfile, choice: BicycleEditorChoice): BicycleProfile {
  if (choice === "with-trailer")
    return { ...bike, trailer: bike.trailer === "none" ? "detached" : bike.trailer };
  return {
    ...bike,
    kind: choice,
    lengthCm: choice === bike.kind ? bike.lengthCm : null,
    trailer: "none",
    trailerWidthCm: null,
  };
}

export function needsBicycleLength(bike: BicycleProfile): boolean {
  return ["cargo", "tandem", "recumbent", "adaptive", "other"].includes(bike.kind)
    || bike.lengthCm !== null && bike.lengthCm > 200;
}
