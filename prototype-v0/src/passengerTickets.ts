import { swissDateTimeInput } from "./departure.ts";
import { normalizeCode, operatorCode } from "./normalization.ts";
import { domesticSwissLeg, replacementService } from "./transitScope.ts";
import { tpgZone10Leg } from "./tpgZone10.ts";
import { validPassOn } from "./travelProfile.ts";
import { knownPrice, type Priced, type PriceSource } from "./priced.ts";
import type { FareProfile } from "./fares.ts";
import type { FareOffer, OnlineFare } from "./onlineFare.ts";
import type { TransitLeg } from "./routing.ts";

type KnownPrice = Extract<Priced, { known: true }>;
export type PassengerFareComparison = {
  baseline: Priced;
  cheaperAlternatives: KnownPrice[];
  selected: Priced;
  savingChf: number | null;
};

// These are local evidence-review boundaries, not publisher expiry dates.
// The announced December prices do not extend the reviewed network coverage.
export const PASSENGER_DAY_PASS_REVIEW = { checked: "2026-11-18", from: "2026-11-18", through: "2026-12-12" };
export const PASSENGER_DAY_PASS_RATES = [
  { from: "2026-11-18", halfFare: { second: 78, first: 128 }, child: { second: 19, first: 33 }, friends: { second: 80, first: 120 } },
  { from: "2026-12-13", halfFare: { second: 81, first: 134 }, child: { second: 19, first: 33 }, friends: { second: 80, first: 120 } },
] as const;
const source = (title: string, slug: string): PriceSource => ({ title, url: `https://www.sbb.ch/en/offers/${slug}`, checked: PASSENGER_DAY_PASS_REVIEW.checked });
const HALF_FARE_DAY = source("SBB Day Pass for the Half Fare Travelcard", "day-pass-for-the-half-fare-travelcard");
const CHILD_DAY = source("SBB Day Pass for Children", "day-pass-children");
const FRIENDS_DAY = source("SBB Friends Day Pass for Youth", "friends-day-pass-youth");

/** Passenger GA-area coverage is deliberately independent of bicycle acceptance,
 * bicycle-pass participation and bicycle reservation rules. Retain the existing
 * narrow reviewed passenger operator/mode scope; unknown operators need quotes. */
export function passengerDayPassCoverage(legs: TransitLeg[]): boolean {
  const transit = legs.filter(l => l.mode === "transit");
  return transit.length > 0 && transit.every(leg => {
    if (!leg.departure || !leg.arrival || !Number.isFinite(+leg.departure) || !Number.isFinite(+leg.arrival)
      || +leg.arrival <= +leg.departure || !domesticSwissLeg(leg) || replacementService(leg)) return false;
    const start = swissDateTimeInput(leg.departure).slice(0, 10), end = swissDateTimeInput(leg.arrival).slice(0, 10);
    if (start < PASSENGER_DAY_PASS_REVIEW.from || end > PASSENGER_DAY_PASS_REVIEW.through) return false;
    const operator = operatorCode(leg.operator), category = normalizeCode(leg.category);
    if (operator === "SBB") return ["IC", "IR", "RE", "S", "R", "EC", "ICE", "RJX"].includes(category);
    if (operator === "BLS") return ["S", "R", "RE", "IR"].includes(category);
    if (operator === "SOB") return ["IR", "PE"].includes(category);
    if (operator === "ZB") return ["S", "R", "RE", "IR", "PE"].includes(category);
    if (["VBZ", "VBG", "VZO", "STBW"].includes(operator)) return ["T", "TRAM", "B", "BUS", "NFB", "TROLLEYBUS"].includes(category);
    return tpgZone10Leg(leg);
  });
}

function dayPassWindow(legs: TransitLeg[]) {
  const transit = legs.filter(l => l.mode === "transit");
  if (!transit.length || transit.some((leg, i) => !leg.departure || !leg.arrival
    || !Number.isFinite(+leg.departure) || !Number.isFinite(+leg.arrival) || +leg.arrival <= +leg.departure
    || i > 0 && +leg.departure < +transit[i - 1].arrival!)) return null;
  const day = swissDateTimeInput(transit[0].departure!).slice(0, 10);
  const end = swissDateTimeInput(transit.at(-1)!.arrival!);
  // Calendar arithmetic in UTC obtains the next date; validity is then checked
  // in Zurich wall time so DST never changes the 05:00 cutoff.
  const nextDay = new Date(Date.parse(day + "T12:00:00Z") + 86_400_000).toISOString().slice(0, 10);
  if (!(end.slice(0, 10) === day || end.slice(0, 10) === nextDay && end.slice(11) < "05:00")) return null;
  return { day, endDay: end.slice(0, 10), nextDay };
}

function fixedPassengerDayPasses(legs: TransitLeg[], profile: FareProfile): Priced[] {
  const window = dayPassWindow(legs);
  if (!window || !passengerDayPassCoverage(legs) || profile.organizedGroup || profile.otherPass?.name
    || profile.age == null || !Number.isInteger(profile.age) || profile.age < 6 || profile.passenger === "ga") return [];
  const rates = [...PASSENGER_DAY_PASS_RATES].reverse().find(rate => rate.from <= window.day);
  if (!rates) return [];
  const travelClass = profile.travelClass === "first" ? "first" : "second";
  const conditions = [
    `For ${window.day}, ${travelClass === "first" ? "1st" : "2nd"} class; valid until 05:00 on ${window.nextDay} (Swiss time).`,
    "Covers the reviewed passenger journey in the GA area. Bicycle tickets and reservations remain separate.",
  ];
  const offers: Priced[] = [];
  if (profile.age >= 16 && profile.passenger === "half-fare" && validPassOn(profile, window.day) && validPassOn(profile, window.endDay)) {
    offers.push(knownPrice(rates.halfFare[travelClass], "Day Pass for the Half Fare Travelcard", HALF_FARE_DAY, {
      id: "passenger-half-fare-day", conditions: [...conditions, "A valid Half Fare Travelcard is required for this journey.",
        "Exchange/refund conditions depend on the purchase channel and proof of non-use; check before buying."],
    }));
  }
  if (profile.age < 16) offers.push(knownPrice(rates.child[travelClass], "Day Pass for Children", CHILD_DAY, {
    id: "passenger-child-day", conditions: [...conditions, "For a child aged 6 to under 16; no Half Fare Travelcard is required."],
  }));
  if (profile.age < 25) offers.push(knownPrice(rates.friends[travelClass], "Friends Day Pass for Youth", FRIENDS_DAY, {
    id: "passenger-friends-day", conditions: [...conditions, "For travellers under 25, including a single traveller; no additional Half Fare discount.",
      "Exchange or refund only before validity begins; no partial refund."],
  }));
  return offers;
}

export function quotedFarePrice(offer: FareOffer, online: OnlineFare): Priced {
  return knownPrice(offer.chf, offer.product, {
    title: "OJP integration fare", url: "https://opentransportdata.swiss/en/cookbook/open-journey-planner-ojp-landing-page/ojp-fare/", checked: online.checked,
  }, { id: offer.productId, environment: "test", basis: "quoted", checkedAt: online.checked,
    flexibility: offer.flexibility ?? (offer.productId === "125" ? "flexible" : offer.productId === "84004" || /sparbillett|supersaver/i.test(offer.product) ? "train-bound" : "unknown"),
    availability: offer.availability ?? (offer.productId === "125" ? "unknown" : "capacity-limited"), conditions: offer.conditions ?? [],
  });
}

export function quotedPassengerJourneyMatches(legs: TransitLeg[], online: OnlineFare): boolean {
  const transit = legs.filter(l => l.mode === "transit");
  const first = legs.findIndex(l => l.mode === "transit"), last = legs.reduce((n, leg, i) => leg.mode === "transit" ? i : n, -1);
  const stationary = (leg: TransitLeg) => !!leg.departure && !!leg.arrival && +leg.departure === +leg.arrival
    && leg.cyclingRoute?.minutes === 0 && leg.cyclingRoute.distanceKm === 0
    && (!!leg.fromId && leg.fromId === leg.toId || !!leg.fromPoint && !!leg.toPoint
      && leg.fromPoint.lat === leg.toPoint.lat && leg.fromPoint.lon === leg.toPoint.lon);
  if (legs.slice(first + 1, last).some(l => l.mode === "unknown" || l.mode === "stop" || l.mode === "bike" && !stationary(l))) return false;
  return !!online.segments && transit.length > 0 && online.segments.length === transit.length && transit.every((leg, i) => {
    const segment = online.segments![i];
    return segment.from === leg.fromId && segment.to === leg.toId && !!leg.departure && !!leg.arrival
      && Date.parse(segment.departure) === +leg.departure && Date.parse(segment.arrival) === +leg.arrival
      && (segment.journeyRef ?? "") === (leg.ojp?.journeyRef ?? "");
  });
}

function quotedPassengerAlternatives(legs: TransitLeg[], profile: FareProfile, online?: OnlineFare): Priced[] {
  if (!online?.passenger || online.status === "unavailable" || !online.traveller || online.traveller.age !== profile.age
    || online.traveller.passenger !== profile.passenger || online.traveller.travelClass !== profile.travelClass
    || !quotedPassengerJourneyMatches(legs, online)) return [];
  // Equal endpoints and times can still describe co-timed services. A newly
  // selected train-bound discount requires exact service identity on every leg.
  const exactServices = legs.filter(leg => leg.mode === "transit").every((leg, i) => !!leg.ojp?.journeyRef.trim()
    && online.segments![i].journeyRef === leg.ojp.journeyRef);
  return (online.passengerAlternatives ?? []).filter(offer => offer.conditionsVerified === true && offer.currency === "CHF" && offer.travelClass === profile.travelClass
    && !!offer.scope?.fromLegId && !!offer.scope.toLegId && offer.scope.fromLegId === online.passenger!.scope?.fromLegId
    && offer.scope.toLegId === online.passenger!.scope?.toLegId && Array.isArray(offer.requiredCards)
    && offer.requiredCards.every(card => card === "HTA" && profile.passenger === "half-fare")
    && ["flexible", "train-bound"].includes(offer.flexibility ?? "unknown")
    && (offer.flexibility !== "train-bound" || exactServices)
    && Number.isFinite(offer.chf) && offer.chf >= 0 && offer.chf < online.passenger!.chf)
    .map(offer => quotedFarePrice(offer, online));
}

/** Improve a known profile-specific baseline only. Missing prices and existing
 * zero entitlements are not replaced by a purchasable pass or advertised floor. */
export function comparePassengerTickets(legs: TransitLeg[], profile: FareProfile, baseline: Priced, online?: OnlineFare): PassengerFareComparison {
  const omittedDiscounts = [
    ...(profile.organizedGroup ? ["Ordinary per-person fare; organized-group discounts are not compared."] : []),
    ...(profile.otherPass?.name ? [`Coverage or further discounts from ${profile.otherPass.name} are not included in this ordinary fare.`] : []),
  ];
  const withScope = (price: Priced): Priced => price.known && price.offer.chf > 0 && omittedDiscounts.length
    ? { ...price, offer: { ...price.offer, conditions: [...price.offer.conditions, ...omittedDiscounts] } } : price;
  baseline = withScope(baseline);
  if (!baseline.known || baseline.offer.chf <= 0) return { baseline, cheaperAlternatives: [], selected: baseline, savingChf: null };
  const candidates = [...quotedPassengerAlternatives(legs, profile, online), ...fixedPassengerDayPasses(legs, profile)].map(withScope);
  const cheaper = candidates.filter((price): price is KnownPrice => price.known && price.offer.chf < baseline.offer.chf);
  const cheaperAlternatives = [...new Map(cheaper.map(price => [JSON.stringify(price.offer), price])).values()]
    .sort((a, b) => a.offer.chf - b.offer.chf || Number(a.offer.provenance.environment === "test") - Number(b.offer.provenance.environment === "test"));
  const selected = cheaperAlternatives[0] ?? baseline;
  return { baseline, cheaperAlternatives, selected, savingChf: cheaperAlternatives.length ? Math.round((baseline.offer.chf - selected.offer.chf) * 100) / 100 : null };
}

export function flexiblePassengerPrice(comparison: PassengerFareComparison): Priced {
  const flexible = [comparison.baseline, ...comparison.cheaperAlternatives]
    .filter((price): price is KnownPrice => price.known && price.offer.flexibility === "flexible")
    .sort((a, b) => a.offer.chf - b.offer.chf);
  return flexible[0] ?? comparison.selected;
}
