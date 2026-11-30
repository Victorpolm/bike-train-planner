import { CAPABILITIES_ID, type RuntimeCapabilities } from "../src/capabilities.ts";
import { formationKey, type FormationEnvironment } from "./formationService.ts";

export function publicCapabilities(env: FormationEnvironment & { OJP_API_KEY?: string; SWISS_TIMETABLE_URL?: string }): RuntimeCapabilities {
  return { ojp: !!env.OJP_API_KEY?.trim().replace(/^Bearer\s+/i, "").trim(),
    formation: !!formationKey(env), nationalTimetable: !!env.SWISS_TIMETABLE_URL };
}
export function injectCapabilities(html: string, env: Parameters<typeof publicCapabilities>[0]) {
  const script = `<script id="${CAPABILITIES_ID}" type="application/json">${JSON.stringify(publicCapabilities(env))}</script>`;
  const existing = /<script\b(?=[^>]*\bid=["']reroute-capabilities["'])[^>]*>[\s\S]*?<\/script>/i;
  return existing.test(html) ? html.replace(existing, script) : html.replace(/<\/head>/i, script + "</head>");
}
