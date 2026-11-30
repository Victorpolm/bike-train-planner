import { freshFormation } from "./formation.ts";
import type { Network } from "./model.ts";
import type { RoutingRequest } from "./routingRequest.ts";

type Snapshot = { prototype: object | null; names: string[]; values: unknown[]; kind: "object" | "map" | "set" | "date" };
const changedNetworks = new WeakMap<Network, number>();
/** Optional eager invalidation at known mutation boundaries. The structural guard
 * remains necessary because published graphs retain mutable nested aliases. */
export function markRoutingChanged(network: Network) {
  changedNetworks.set(network, (changedNetworks.get(network) ?? 0) + 1);
}

/** Collision-free value comparison without serializing geometry into a giant
 * string. O(input graph) validation is deliberate until ownership is immutable. */
export class MutationRevision {
  private snapshots = new WeakMap<object, Snapshot>();
  private roots: readonly unknown[] = [];
  private revision = 0;
  observe(inputs: readonly unknown[]): number | undefined {
    let changed = inputs.length !== this.roots.length || inputs.some((v, i) => !Object.is(v, this.roots[i]));
    const seen = new Set<object>();
    const visit = (value: unknown): void => {
      if (value === null || value === undefined || ["string", "number", "boolean"].includes(typeof value)) return;
      if (typeof value !== "object") throw new Error("Unsupported routing input");
      if (seen.has(value)) return;
      seen.add(value);
      const prototype = Object.getPrototypeOf(value), names = Object.getOwnPropertyNames(value);
      if (Object.getOwnPropertySymbols(value).length) throw new Error("Unsupported routing symbol");
      let kind: Snapshot["kind"] = "object", values: unknown[];
      if (prototype === Date.prototype && !names.length) { kind = "date"; values = [(value as Date).getTime()]; }
      else if (prototype === Map.prototype && !names.length) {
        kind = "map"; values = [];
        for (const [key, item] of value as Map<unknown, unknown>) values.push(key, item);
      } else if (prototype === Set.prototype && !names.length) { kind = "set"; values = [...value as Set<unknown>]; }
      else {
        if (prototype !== Object.prototype && prototype !== null && prototype !== Array.prototype) throw new Error("Unsupported routing shape");
        values = names.map(name => {
          const descriptor = Object.getOwnPropertyDescriptor(value, name)!;
          if (!("value" in descriptor)) throw new Error("Unsupported routing accessor");
          return descriptor.value;
        });
      }
      const old = this.snapshots.get(value);
      if (!old || old.prototype !== prototype || old.kind !== kind || old.names.length !== names.length
        || names.some((name, i) => name !== old.names[i]) || old.values.length !== values.length
        || values.some((item, i) => !Object.is(item, old.values[i]))) {
        changed = true; this.snapshots.set(value, { prototype, names, values, kind });
      }
      for (const item of values) visit(item);
    };
    try { inputs.forEach(visit); }
    catch { this.revision++; this.roots = []; return undefined; }
    this.roots = [...inputs];
    if (changed) this.revision++;
    return this.revision;
  }
}

/** Formation evidence can become stale without any graph mutation. Include its
 * actual validity state, including both the future-clock and expiry boundaries. */
export function routingEvidenceClock(network: Network, now = Date.now()): string {
  let key = "";
  for (const edge of network.edges.values()) key += freshFormation(edge.leg.bicycleEvidence?.formation, now) ? "1" : "0";
  return key;
}

export class RoutingRevisions {
  private graph = new MutationRevision();
  private evidence = new MutationRevision();
  private request = new MutationRevision();
  key(input: RoutingRequest, now = Date.now()): string | undefined {
    const graph = this.graph.observe([input.network.stops, input.network.cycling, input.network.walking,
      input.network.cyclingVariants, input.network.acquisitionCycling]);
    const evidence = this.evidence.observe([input.network.edges]);
    const request = this.request.observe([input.origin, input.destination, input.start, input.options, input.waypoints, input.extended, input.analysis]);
    return graph === undefined || evidence === undefined || request === undefined ? undefined
      : `${graph}:${evidence}:${request}:${changedNetworks.get(input.network) ?? 0}:${routingEvidenceClock(input.network, now)}`;
  }
}
