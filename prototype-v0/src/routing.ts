import { validateCyclingPace, type CyclingPace } from "./cyclingPace.ts";
import type { CyclingRoute } from "./cycling.ts";
import type { BicycleEvidence } from "./bicyclePermission.ts";
const BIKE_SPEED_KMH = 15; // Legacy synthetic experiment only; live journeys use road-route durations.
const MAX_BIKE_MINUTES = 20;
export const MAX_BIKE_DISTANCE_KM =
  (BIKE_SPEED_KMH * MAX_BIKE_MINUTES) / 60;
export const STATION_BUFFER_MINUTES = 3;

export type Point = {
  lat: number;
  lon: number;
};

export type Place = Point & {
  label: string;
  /** Explicit action on arrival at this intermediate stop; absent retains possession. */
  bicycleAction?: "park" | "collect";
  /** Internal fixed bicycle collection stop, separate from requested visits. */
  bicyclePickup?: boolean;
  /** A required timed facility visit, carried through subsequent searches. */
  visit?: FacilityVisit;
  stopId?: string;
  kind?: string;
  detail?: string;
  source?: "photon";
};

export type Station = Point & {
  id: string;
  name: string;
  distanceKm: number;
  bikeMinutes: number;
  kind?: string;
  cyclingRoute?: CyclingRoute;
  walkMinutes?: number;
  walkingRoute?: import("./walking.ts").WalkingRoute;
};

export type Journey = {
  recovery?: { originalJourneyId:string; confirmedAt:string; from:string; originalPriceReusable:false; completed: {mode:TransitLeg["mode"];from:string;to:string;title:string;minutes:number;departure?:string;arrival?:string;source?:{title:string;url:string;checked:string}}[] };
  realtimeStatus?: { state: import("./realtime.ts").JourneyFeasibility; checkedAt: string; issues: string[] };
  id: string;
  startTime: Date;
  originStation: Station;
  destinationStation: Station;
  departure: Date;
  arrival: Date;
  trainMinutes: number;
  waitMinutes: number;
  totalMinutes: number;
  changes: number;
  services: string[];
  transitLegs: TransitLeg[];
  legsIncludeEndpoints?: boolean;
  waypoints?: { place: Place; arrival: Date }[];
};

export type FacilityVisit = Point & {
  id: string; name: string; category: "water" | "toilets" | "repairs" | "food" | "parking";
  minutes: number; note?: string; url?: string; openingHours?: string; seasonal?: string;
};
type CyclingStop = { afterRoute: number; visit: FacilityVisit };

export type TransitLeg = {
  /** Original boarding to a returned intermediate alighting call. */
  intermediateExit?: boolean;
  /** Possession during a movement, or immediately after a declared stop action. */
  bicycleWithTraveller?: boolean;
  /** Actual custody on this service; absent only in older journeys. */
  bicycleOnBoard?: boolean;
  bicycleAction?: "park" | "collect";
  stopIdentities?: import("./transitScope.ts").StopIdentities;
  facilityVisit?: FacilityVisit;
  /** Published departure/arrival stay unchanged for fare and service identity. */
  realtime?: import("./realtime.ts").TransitRealtime;
  movementOffsetMs?: number;
  stationArrival?: import("./staticTransfers.ts").StaticTransferEndpoint;
  stationDeparture?: import("./staticTransfers.ts").StaticTransferEndpoint;
  transferRules?: import("./transferTimes.ts").StationTransferRule[];
  stationTransfer?: boolean;
  stationAccess?: boolean;
  accessRules?: import("./transferTimes.ts").StationAccessRule[];
  cyclingSectionId?: string;
  cyclingSectionLimit?: number;
  mode: "transit" | "walk" | "unknown" | "bike" | "stop";
  from: string | null;
  to: string | null;
  departure: Date | null;
  arrival: Date | null;
  departurePlatform: string | null;
  arrivalPlatform: string | null;
  service: string;
  serviceName: string | null;
  category?: string | null;
  operator?: string | null;
  /** Explicit timetable train identity; independent of a formation lookup. */
  formationReference?: import("./formation.ts").FormationReference;
  /** Last explicit exact-section identity observations; later omissions do not erase contradictions. */
  serviceIdentity?: import("./ojp.ts").OjpServiceIdentity;
  bicycleEvidence?: BicycleEvidence;
  bicycleAttributes?: import("./bicycleCarriage.ts").BicycleAttribute[];
  fareSources?: import("./onlineFare.ts").RetainedFareSource[];
  ojp?: {
    journeyRef: string; operatingDay: string; fromRef: string; toRef: string;
    fromOrder: number; toOrder: number; departure: string; arrival: string;
    bikeFiltered: boolean;
    attributes: import("./bicycleCarriage.ts").BicycleAttribute[];
  };
  direction: string | null;
  fromId?: string;
  toId?: string;
  fromPoint?: Point;
  toPoint?: Point;
  geometry?: Point[];
  // Timetable geometry defaults to stop-to-stop lines, not a street path.
  geometryKind?: "path" | "stops";
  cyclingRoute?: CyclingRoute;
  walkingRoute?: import("./walking.ts").WalkingRoute;
};

export function haversineKm(a: Point, b: Point): number {
  const radiusKm = 6371;
  const toRadians = (value: number) => (value * Math.PI) / 180;
  const dLat = toRadians(b.lat - a.lat);
  const dLon = toRadians(b.lon - a.lon);
  const lat1 = toRadians(a.lat);
  const lat2 = toRadians(b.lat);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * radiusKm * Math.asin(Math.sqrt(h));
}

export function cyclingMinutes(distanceKm: number, pace?: CyclingPace): number {
  if (pace) validateCyclingPace(pace);
  return distanceKm <= 0.001 ? 0 : Math.ceil((distanceKm / (pace?.flatSpeedKmh ?? BIKE_SPEED_KMH)) * 60);
}

export type CyclingComparison = {
  stops?: CyclingStop[];
  distanceKm: number;
  minutes: number;
  departure?: Date;
  arrival: Date;
  outsideTimeWindow?: boolean;
  routes?: CyclingRoute[];
};

// A reference estimate, independent of transit budgets and category selection.
// This is deliberately not represented as a public-transport Journey.
export function cyclingOnly(origin: Place, destination: Place, start: Date, waypoints: Place[] = [], pace?: CyclingPace): CyclingComparison {
  const points = [origin, ...waypoints, destination];
  const distances = points.slice(1).map((point, i) => points[i].stopId && points[i].stopId === point.stopId
    ? 0 : haversineKm(points[i], point));
  const distanceKm = distances.reduce((sum, distance) => sum + distance, 0);
  const minutes = distances.reduce((sum, distance) => sum + cyclingMinutes(distance, pace), 0);
  return { distanceKm, minutes, arrival: new Date(start.getTime() + minutes * 60_000) };
}

export function samplePoints(point: Point): Point[] {
  const radiusKm = 2.5;
  const latDelta = radiusKm / 111.32;
  const lonDelta = radiusKm / (111.32 * Math.cos((point.lat * Math.PI) / 180));

  return [
    point,
    { lat: point.lat + latDelta, lon: point.lon },
    { lat: point.lat - latDelta, lon: point.lon },
    { lat: point.lat, lon: point.lon + lonDelta },
    { lat: point.lat, lon: point.lon - lonDelta },
  ];
}

export function formatMinutes(minutes: number): string {
  minutes = Math.ceil(minutes);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  return remainder ? `${hours} h ${remainder} min` : `${hours} h`;
}

export function parseDurationMinutes(duration: string): number {
  const match = duration.match(/(?:(\d+)d)?(\d{2}):(\d{2}):(\d{2})/);
  if (!match) return 0;
  return (
    Number(match[1] ?? 0) * 24 * 60 +
    Number(match[2]) * 60 +
    Number(match[3]) +
    Math.round(Number(match[4]) / 60)
  );
}
