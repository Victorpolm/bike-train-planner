/** A provider label is evidence about movement, not proof of bicycle access.
 * In particular OSRM's `pushing bike` can hide a ferry (retained Bosco case).
 * Keep it distinct from checked pushing inferred from mapped land-way tags. */
export type StreetMovement = "cycling" | "walking" | "unverified-pushing" | "ferry" | "vehicle" | "unknown";
export type StreetStepEvidence = {
  index: number;
  providerMode: string | null;
  movement: StreetMovement;
  distanceM: number | null;
  providerSeconds: number | null;
};
const nonnegative = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
export function inspectStreetSteps(steps: readonly { mode?: unknown; distance?: unknown; duration?: unknown }[]): StreetStepEvidence[] {
  return steps.map((step, index) => {
    const providerMode = typeof step.mode === "string" ? step.mode : null;
    const movement: StreetMovement = providerMode === "cycling" ? "cycling" : providerMode === "walking" ? "walking"
      : providerMode === "pushing bike" ? "unverified-pushing" : providerMode === "ferry" ? "ferry"
      : ["train", "tram", "bus", "driving", "shuttle train", "cable car"].includes(providerMode ?? "") ? "vehicle" : "unknown";
    return { index, providerMode, movement, distanceM: nonnegative(step.distance), providerSeconds: nonnegative(step.duration) };
  });
}
export class StreetMovementError extends Error {
  readonly evidence: StreetStepEvidence[];
  constructor(evidence: StreetStepEvidence[], allowed: "cycling" | "walking") {
    const rejected = evidence.filter(step => step.movement !== allowed);
    const modes = [...new Set(rejected.map(step => step.movement))];
    const detail = modes.includes("ferry") || modes.includes("vehicle")
      ? "A vehicle segment needs a timetable and a separate bicycle-carriage check."
      : modes.includes("unverified-pushing")
        ? "Pushing-bike labels do not establish a walkable land path or a valid walking duration."
        : "The movement type could not be verified.";
    super(`No ${allowed === "cycling" ? "bicycle-only" : "walking-only"} street path was returned. ${detail}`);
    this.name = "StreetMovementError";
    this.evidence = evidence;
  }
}
export function requireStreetMode(steps: readonly { mode?: unknown; distance?: unknown; duration?: unknown }[], mode: "cycling" | "walking") {
  const evidence = inspectStreetSteps(steps);
  if (!evidence.length || evidence.some(step => step.movement !== mode)) throw new StreetMovementError(evidence, mode);
  return evidence;
}
export function mappedVehicle(tags: Record<string, string>): "ferry" | "vehicle" | null {
  if (tags.route === "ferry" || tags.highway === "ferry" || tags.ferry && !["no", "false", "0"].includes(tags.ferry)) return "ferry";
  if (["train", "tram", "bus", "trolleybus", "funicular", "light_rail", "subway"].includes(tags.route)) return "vehicle";
  return null;
}
