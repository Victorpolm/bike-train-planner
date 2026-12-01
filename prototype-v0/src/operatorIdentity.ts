import registry from "./operator-identities.json" with { type: "json" };

/** Identity only: parent-company membership must not leak to sibling businesses. */
export function operatorIdentity(value?: string | null, day = registry.checked) {
  const key = value?.normalize("NFKC").toUpperCase().replace(/\s+/g, " ").trim() ?? "";
  const current = (registry.identities as Record<string, string[]>)[key];
  const versions=(registry.datedIdentities as Record<string,string[][]>)[key]??(current?[current]:[]);
  const matches=versions.filter(row=>day>=row[3]&&day<=row[4]);
  // Keep overlapping official identities ambiguous; never let a refresh
  // silently select one business or confer its tariff/permission scope.
  if(matches.length!==1)return null;
  const row=matches[0];
  return { businessNumber: row[0], sboid: row[1], abbreviation: row[2], validFrom: row[3], validThrough: row[4], businessTypes: row[5] };
}
