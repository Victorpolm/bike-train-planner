export const CAPABILITIES_ID = "reroute-capabilities";
export type RuntimeCapabilities = { ojp: boolean; formation: boolean; nationalTimetable: boolean };

/** Bootstrap flags are hints only; server handlers still validate every request. */
export function runtimeCapabilities(documentRoot: Pick<Document, "getElementById"> | undefined = typeof document === "undefined" ? undefined : document): RuntimeCapabilities | undefined {
  try {
    const raw = documentRoot?.getElementById(CAPABILITIES_ID)?.textContent;
    if (!raw || raw.length > 256) return undefined;
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object") return undefined;
    const flags = value as Record<string, unknown>;
    return typeof flags.ojp === "boolean" && typeof flags.formation === "boolean" && typeof flags.nationalTimetable === "boolean"
      ? { ojp: flags.ojp, formation: flags.formation, nationalTimetable: flags.nationalTimetable } : undefined;
  } catch { return undefined; }
}
