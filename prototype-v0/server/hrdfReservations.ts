import { swissDateTimeInput } from "../src/departure.ts";
import type { OjpReference } from "../src/ojp.ts";
import type { CarriageRule } from "../src/bicycleCarriage.ts";
import type { ReservationTimetableCheck } from "../src/reservationTimetable.ts";
import { resolveStopIdentities } from "./stopIdentity.ts";
import packed from "./data/bicycle-reservations.json" with { type: "json" };
import packed2027 from "./data/bicycle-reservations-2027.json" with { type: "json" };

export type HrdfReservations = {
  feed: { source: string; url: string; edition: string; validFrom: string; validThrough: string; checked: string };
  journeys: Record<string, { days: string; stops: [string, number | null, number | null][]; vr: [number, number, string | null][] }[]>;
};
const SOURCE = "https://opentransportdata.swiss/en/cookbook/timetable-cookbook/hafas-rohdaten-format-hrdf/";
const validDay = (day: string) => /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(day)) && new Date(day).toISOString().startsWith(day);
function minute(instant: string, operatingDay: string) {
  const time = new Date(instant);
  if (!Number.isFinite(+time) || time.getUTCSeconds() || time.getUTCMilliseconds()) return NaN;
  const [day, clock] = swissDateTimeInput(time).split("T"), [hour, minutes] = clock.split(":").map(Number);
  return (Date.parse(day) - Date.parse(operatingDay)) / 86400000 * 1440 + hour * 60 + minutes;
}
function active(hex: string, day: number) {
  // HRDF BITFELD begins with two sentinel bits, not with timetable day one.
  const bit = day + 2;
  return /^[0-9a-f]+$/i.test(hex) && !!(parseInt(hex[Math.floor(bit / 4)] ?? "0", 16) & (8 >> bit % 4));
}
export function lookupHrdfReservation(ref: OjpReference, data: HrdfReservations, resolveStop: (ref: string) => string | null = r => /^85\d{5}$/.test(r) ? r : null): ReservationTimetableCheck {
  const source = { title: "Swiss HRDF bicycle-reservation timetable", url: SOURCE, checked: data.feed.checked };
  const result = (status: ReservationTimetableCheck["status"]) => ({ status, source, edition: data.feed.edition, validFrom: data.feed.validFrom, validThrough: data.feed.validThrough });
  if (!validDay(ref.operatingDay) || ref.operatingDay < data.feed.validFrom || ref.operatingDay > data.feed.validThrough) return result("out-of-period");
  const variants = data.journeys[ref.journeyRef];
  if (!variants) return result("no-match");
  const from = resolveStop(ref.fromRef), to = resolveStop(ref.toRef);
  if (!from || !to) return result("unmatched-section");
  const date = (Date.parse(ref.operatingDay) - Date.parse(data.feed.validFrom)) / 86400000;
  const departure = minute(ref.departure, ref.operatingDay), arrival = minute(ref.arrival, ref.operatingDay);
  const matches: boolean[] = [];
  for (const variant of variants) {
    if (!active(variant.days, date)) continue;
    for (let i = 0; i < variant.stops.length; i++) {
      if (variant.stops[i][0] !== from || variant.stops[i][2] !== departure) continue;
      for (let j = i + 1; j < variant.stops.length; j++) {
        if (variant.stops[j][0] !== to || variant.stops[j][1] !== arrival) continue;
        matches.push(variant.vr.some(([start, end, mask]) => start < j && end > i && (mask === null || active(mask, date))));
      }
    }
  }
  if (matches.some(Boolean) && matches.some(m => !m)) return result("ambiguous");
  return result(matches.length && matches.every(Boolean) ? "matched" : "no-match");
}
export function mergeHrdfReservation(rule: CarriageRule, check: ReservationTimetableCheck): CarriageRule {
  if (check.status !== "matched") return { ...rule, reservationTimetable: check };
  const conflict = rule.bikeReservation === "not-required" || rule.notes.some(n => /conflicting reservation/i.test(n));
  return { ...rule, reservationTimetable: check, bikeReservation: conflict ? "unknown" : "required", reservationUnspecified: false,
    notes: [...new Set([...rule.notes, `The Swiss HRDF timetable (${check.edition}) requires a bicycle reservation on this dated section.`,
      ...(conflict ? ["The provider gives conflicting reservation conditions. Confirm with the operator before boarding."] : [])])] };
}
// Select by the service's operating day, not today's date or a shifted arrival
// date. Preserve the old edition for historical and pre-change searches.
const bundles=[packed,packed2027];
const bundleForDay=(day:string)=>validDay(day)?bundles.find(data=>day>=data.feed.validFrom&&day<=data.feed.validThrough):undefined;
const loaded = new Map<string, Promise<HrdfReservations>>();
function shardNumber(value: string) {
  let hash = 2166136261;
  for (const char of value) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
  return hash % 64;
}
export function bundledHrdfReservations(journeyRef: string, operatingDay=packed.feed.validFrom): Promise<HrdfReservations> {
  const bundle=bundleForDay(operatingDay);
  if(!bundle)return Promise.reject(new RangeError("No reviewed HRDF edition for this operating day"));
  const shard = shardNumber(journeyRef), key=bundle.feed.validFrom+":"+shard, cached = loaded.get(key);
  if (cached) { loaded.delete(key); loaded.set(key, cached); return cached; }
  // Never parse the whole national index in a 128 MB Worker. Each shard is
  // bounded to 1.5 MB uncompressed; retain only eight recently used shards.
  const pending = (async () => {
    const bytes = Uint8Array.from(atob(bundle.shards[shard]), c => c.charCodeAt(0));
    const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip")).getReader();
    const decoder = new TextDecoder(); let raw = "", size = 0;
    try { for (;;) { const { value, done } = await reader.read(); if (done) break;
      size += value.byteLength; if (size > 1_500_000) throw new Error("Reservation index too large"); raw += decoder.decode(value, { stream: true });
    } } finally { await reader.cancel().catch(() => {}); }
    const data = JSON.parse(raw + decoder.decode()) as HrdfReservations;
    if (data.feed.source !== SOURCE || !validDay(data.feed.validFrom) || !validDay(data.feed.validThrough)
      || JSON.stringify(data.feed) !== JSON.stringify(bundle.feed) || !data.journeys) throw new Error("Invalid reservation index");
    return data;
  })().catch(error => { if (loaded.get(key) === pending) loaded.delete(key); throw error; });
  if (loaded.size >= 8) loaded.delete(loaded.keys().next().value!);
  loaded.set(key, pending);
  return pending;
}
export async function enrichHrdfReservation(rule: CarriageRule, ref: OjpReference): Promise<CarriageRule> {
  const bundle=bundleForDay(ref.operatingDay),feed=bundle?.feed??packed2027.feed;
  const check=(status:ReservationTimetableCheck["status"])=>({status,source:{title:"Swiss HRDF bicycle-reservation timetable",url:SOURCE,checked:feed.checked},
    edition:feed.edition,validFrom:feed.validFrom,validThrough:feed.validThrough});
  try {
    if (rule.unplanned) return { ...rule, reservationTimetable:check("no-match") };
    if(!bundle)return mergeHrdfReservation(rule,check("out-of-period"));
    const [data, identities] = await Promise.all([bundledHrdfReservations(ref.journeyRef,ref.operatingDay), resolveStopIdentities(ref.fromRef, ref.toRef)]);
    return mergeHrdfReservation(rule, lookupHrdfReservation(ref, data, id => /^85\d{5}$/.test(id) ? id
      : [identities?.departure, identities?.arrival].find(identity => identity?.ref === id && /^85\d{5}$/.test(identity.stationId))?.stationId ?? null));
  } catch {
    return mergeHrdfReservation(rule,check("unavailable"));
  }
}
