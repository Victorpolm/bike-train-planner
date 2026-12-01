import { bundledTransferData, type TransferData } from "./transferFeeds.ts";
import type { StopIdentity, StopIdentities } from "../src/transitScope.ts";
import type { OjpQuery, OjpStopReference } from "../src/ojp.ts";

/** Official stop aliases, independent of platform resolution and transfer dates. */
export function stopIdentityIndex(data: TransferData) {
  const ids = new Map<string, string>(), conflicts = new Set<string>();
  for (const row of data.stops) if (row[2]) for (const ref of [row[0], row[1], row[2]]) {
    if (!ref) continue;
    if (ids.has(ref) && ids.get(ref) !== row[2]) conflicts.add(ref);
    else ids.set(ref, row[2]);
  }
  for (const ref of conflicts) ids.delete(ref);
  return (ref: string): StopIdentity | undefined => {
    const stationId = ids.get(ref);
    return stationId ? { ref, stationId, source: data.feed.source, edition: data.feed.version } : undefined;
  };
}
let lookup: Promise<ReturnType<typeof stopIdentityIndex>> | undefined;
export async function resolveStopIdentities(fromRef: string, toRef: string): Promise<StopIdentities | undefined> {
  try {
    const resolve = await (lookup ??= bundledTransferData().then(stopIdentityIndex).catch(error => { lookup = undefined; throw error; }));
    return { departure: resolve(fromRef), arrival: resolve(toRef) };
  } catch { return undefined; }
}

/** Exact original/parent relations from the publisher, not SLOID arithmetic. */
export function stopReferenceIndex(data: TransferData) {
  const refs = new Map<string, OjpStopReference>(), conflicts = new Set<string>();
  const usable = (ref: string) => /^ch:\d+:sloid:[A-Za-z0-9:._-]+$/.test(ref)
    || /^\d{7}$/.test(ref) && !ref.startsWith("85");
  const add = (alias: string, value: OjpStopReference | undefined) => {
    if (!alias || !value || conflicts.has(alias)) return;
    const previous = refs.get(alias);
    if (previous && previous.ref !== value.ref) { refs.delete(alias); conflicts.add(alias); }
    else if (!previous || value.kind === "StopPlaceRef") refs.set(alias, value);
  };
  for (const row of data.stops) {
    const original = usable(row[1]) ? row[1] : usable(row[0]) ? row[0] : undefined;
    const own: OjpStopReference | undefined = original
      ? { ref: original, kind: row[5] === "1" ? "StopPlaceRef" : "StopPointRef" } : undefined;
    add(row[0], own); add(row[1], own);
    const parent = row[3] >= 0 ? data.stops[row[3]] : undefined;
    const parentRef = parent?.[5] === "1" && (usable(parent[1]) ? parent[1] : usable(parent[0]) ? parent[0] : undefined);
    // A station's legacy ID must not select an arbitrary platform. Multiple
    // distinct parents or independent points are ambiguous and use coordinates.
    const station: OjpStopReference | undefined = parentRef ? { ref: parentRef, kind: "StopPlaceRef" }
      : row[5] === "1" || row[3] < 0 && !row[4] ? own : undefined;
    add(row[2], station);
  }
  return (ref: string): OjpStopReference | undefined => conflicts.has(ref) ? undefined : refs.get(ref)
    ?? (/^\d{7}$/.test(ref) && !ref.startsWith("85") ? { ref, kind: "StopPlaceRef" } : undefined);
}
let referenceLookup: Promise<ReturnType<typeof stopReferenceIndex>> | undefined;
export async function resolveOjpQuery(query: OjpQuery): Promise<OjpQuery> {
  let resolve: ReturnType<typeof stopReferenceIndex> | undefined;
  try {
    resolve = await (referenceLookup ??= bundledTransferData().then(stopReferenceIndex).catch(error => { referenceLookup = undefined; throw error; }));
  } catch { /* Missing identity data leaves the existing coordinate request usable. */ }
  const stop = ({ id, name, lat, lon }: OjpQuery["from"]): OjpQuery["from"] => ({ id, name, lat, lon,
    reference: resolve ? resolve(id) : /^\d{7}$/.test(id) && !id.startsWith("85") ? { ref: id, kind: "StopPlaceRef" } : undefined });
  // Discard any caller-supplied reference: only the checked ID mapping above
  // determines what the upstream request and cache actually identify.
  return { from: stop(query.from), to: stop(query.to), departure: query.departure, arriveBy: query.arriveBy };
}
