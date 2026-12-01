import { tariffSource } from "./tariffSources.ts";

// Second-class full / reduced single-ticket amounts. The 2027 table was
// read and visually checked in the publisher's PDF, §1.2.1 (page 1).
// A rate table is not evidence of the zones traversed by a dated service.
const historical: Record<number, [number, number]> = { 2: [4.7, 3.3], 3: [7.2, 3.6], 4: [9.4, 4.7], 5: [11.4, 5.7], 6: [13.6, 6.8], 7: [15.8, 7.9], 8: [18, 9] };
const announced: Record<number, [number, number]> = { 2: [4.8, 3.4], 3: [7.4, 3.7], 4: [9.6, 4.8], 5: [11.6, 5.8], 6: [13.8, 6.9], 7: [16.2, 8.1], 8: [18.4, 9.2] };
export function publishedZvvZoneRates(day: string) {
  const source=tariffSource(day >= "2026-12-13" ? "zvv-next" : "zvv");
  return day < source.validFrom || day > source.validThrough ? null
    : { source, rates: day >= "2026-12-13" ? announced : historical };
}
