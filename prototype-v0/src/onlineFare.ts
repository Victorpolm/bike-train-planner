import { readBicycle, validPassOn } from "./travelProfile.ts";
import { readFareProfile } from "./fares.ts";
import type { TransitLeg } from "./routing.ts";
import type { FareProfile } from "./fares.ts";
import { bicyclePermission } from "./bicyclePermission.ts";
import { bicycleOnTransitLeg } from "./bicycleAvailability.ts";

export type FareSegment = { from: string; to: string; departure: string; arrival: string; journeyRef?: string;
  fromName?: string; toName?: string; fromPoint?: { lat: number; lon: number }; toPoint?: { lat: number; lon: number } };
// Public timetable data, signed by our server. Contains no API credentials.
export type RetainedFareSource = { id: string; payload: string };
export type FareQuery = { segments: FareSegment[]; passenger: FareProfile["passenger"]; bicycle: boolean;
  age?: number; travelClass?: "first" | "second";
  sources?: RetainedFareSource[] };
export type FareOffer = { chf: number; product: string; productId: string; flexibility?: "flexible" | "train-bound" | "unknown"; availability?: "capacity-limited" | "unknown";
  currency?: "CHF"; travelClass?: "first" | "second"; requiredCards?: string[];
  scope?: { fromLegId: string; toLegId: string }; conditions?: string[]; conditionsVerified?: boolean;
  validity?: { from?: string; until?: string }; authorityRef?: string };
export type OnlineFare = { status: "quoted" | "partial" | "unavailable"; checked: string;
  passenger: FareOffer | null; bicycle: FareOffer | null; reason?: string; environment: "test";
  // The baseline stays intact; alternatives share this response's provenance
  // and cover the exact validated request segments below.
  passengerAlternatives?: FareOffer[]; segments?: FareSegment[];
  traveller?: { age: number; travelClass: "first" | "second"; passenger: FareProfile["passenger"] };
  itinerarySource?: "retained" | "assembled" | "lookup" };

function selectedSources(transit: TransitLeg[], walks: TransitLeg[]): RetainedFareSource[] | undefined {
  if (transit.some(l => !l.fareSources?.length)) return undefined;
  // A walking connection can come from a third provider response, independent
  // of either selected service. Keep its evidence when combining graph edges.
  const legs = [...transit, ...walks.filter(l => l.fareSources?.length)];
  const candidates = [...new Map(legs.flatMap(l => l.fareSources!).map(s => [s.id, s])).values()];
  const uncovered = new Set(legs), selected: RetainedFareSource[] = [];
  // Prefer a source containing the whole selected itinerary. Otherwise send
  // each source once, even if several selected legs share its original trip.
  while (uncovered.size) {
    const coverage = (s: RetainedFareSource) => [...uncovered].filter(l => l.fareSources!.some(x => x.id === s.id));
    candidates.sort((a, b) => coverage(b).length - coverage(a).length);
    const source = candidates.shift();
    if (!source || !coverage(source).length) return undefined;
    coverage(source).forEach(l => uncovered.delete(l)); selected.push(source);
  }
  return selected.length <= 8 ? selected : undefined;
}

export function fareQuery(legs: TransitLeg[], profile: FareProfile, takeBikeOnTransit = true): FareQuery | null {
  profile = readFareProfile(profile);
  // Unreviewed regional/group concessions do not erase an ordinary per-person
  // quote. They are not sent as provider entitlements or applied as discounts.
  if (profile.age == null || profile.age < 6) return null;
  const bike = readBicycle(profile.bicycle);
  const ordinaryBike = bike.kind === "ordinary" && bike.carriage === "unfolded" && bike.trailer === "none"
    && ["pedal", "assist25", "speed45"].includes(bike.drive) && (bike.lengthCm === null || bike.lengthCm <= 200);
  if (legs.some(l=>l.departure && !validPassOn(profile,l.departure.toISOString().slice(0,10)))) return null;
  const first = legs.findIndex(l => l.mode === "transit");
  const last = legs.reduce((n, l, i) => l.mode === "transit" ? i : n, -1);
  // A cycle between trains interrupts the fare journey. Do not silently quote
  // a different all-transit route or sum overlapping through tickets.
  const stationary = (l: TransitLeg) => !!l.departure && !!l.arrival && +l.departure === +l.arrival
    && l.cyclingRoute?.minutes === 0 && l.cyclingRoute.distanceKm === 0
    && (!!l.fromId && l.fromId === l.toId || !!l.fromPoint && !!l.toPoint
      && l.fromPoint.lat === l.toPoint.lat && l.fromPoint.lon === l.toPoint.lon);
  if (first < 0 || legs.slice(first, last + 1).some(l => l.mode === "unknown" || l.mode === "stop" || l.mode === "bike" && !stationary(l))) return null;
  const transit = legs.filter(l => l.mode === "transit");
  if (transit.length > 8 || transit.some(l => !l.fromId || !l.toId || !l.departure || !l.arrival)) return null;
  // Graph stops may also contain complete cycling routes and cache timestamps.
  // Send only coordinates: the extra data exceeded the server's request limit
  // and changed quote cache keys whenever station access was refined.
  const point = (p: TransitLeg["fromPoint"]) => p ? { lat: p.lat, lon: p.lon } : undefined;
  const sources = selectedSources(transit, legs.slice(first, last + 1).filter(l => l.mode === "walk"));
  return { segments: transit.map(l => ({ from: l.fromId!, to: l.toId!, departure: l.departure!.toISOString(),
    arrival: l.arrival!.toISOString(), fromName: l.from ?? undefined, toName: l.to ?? undefined,
    fromPoint: point(l.fromPoint), toPoint: point(l.toPoint), ...(l.ojp ? { journeyRef: l.ojp.journeyRef } : {}) })),
    passenger: profile.passenger, age: profile.age, travelClass: profile.travelClass,
    bicycle: transit.every(l => bicycleOnTransitLeg(l, takeBikeOnTransit)) && !profile.organizedGroup && ordinaryBike && !profile.annualBikePass && (!profile.existingBikePass || profile.existingBikePass === "none")
      && !transit.some(l => bicyclePermission(l, profile) === "prohibited"), ...(sources ? { sources } : {}) };
}
