import { swissDateTimeInput } from "./departure.ts";
import { swissStopId } from "./transitScope.ts";
import type { TransitLeg } from "./routing.ts";
import { readFareProfile, type FareProfile } from "./fares.ts";
import { bicycleOnTransitLeg } from "./bicycleAvailability.ts";

// These are confirmation details for the traveller, not public SBB URL parameters.
export function sbbProfileChecklist(profile?: FareProfile, takeBike = true): string {
  const p = readFareProfile(profile);
  const age = p.age ?? 30;
  const childCard = age < 16 && p.childCard && p.childCard !== "none"
    ? { junior: "Junior Travelcard", "co-travel": "Children's Co-Travelcard", "child-ga": "GA for Children" }[p.childCard]
    : null;
  const card = childCard ?? (p.passenger === "ga" ? `GA ${p.gaClass === "first" ? "1st" : "2nd"} class`
    : p.passenger === "half-fare" ? "Half Fare" : age < 6 ? "under-six passenger" : age < 16 ? "child fare" : "no discount travelcard");
  const details = [`age ${age}`, card, `${p.travelClass === "first" ? "1st" : "2nd"} class`];
  if (p.otherPass?.name) details.push(p.otherPass.name);
  if (takeBike) {
    details.push("1 bicycle");
    if (p.annualBikePass) details.push("annual Bike Pass");
    else if (p.existingBikePass === "mobility") details.push("mobility-aid Bike Pass");
    else if (p.existingBikePass === "day" || p.existingBikePass === "multi-day") {
      const name = p.existingBikePass === "day" ? "Bike Day Pass" : "multi-day bike pass field";
      details.push(`${name}${p.bikePassDate && p.bikePassDate !== "invalid" ? ` (${p.bikePassDate})` : ""}`);
    }
  } else details.push("no bicycle on public transport");
  return details.join(" · ");
}

// SBB's documented deep link is a timetable search, not a stable itinerary ID.
// Never use selected_trip=0: it selects SBB's first result, not our connection.
type Stop = { value: string; type: "ID"; label: string };
function stop(leg: TransitLeg, end: "departure" | "arrival"): Stop | null {
  const name = end === "departure" ? leg.from : leg.to;
  const raw = end === "departure" ? leg.fromId : leg.toId;
  const id = swissStopId(leg, end) ?? (/^\d{7}$/.test(raw ?? "") ? raw : null);
  return id && name ? { value: id, type: "ID", label: name } : null;
}
function link(legs: TransitLeg[], takeBike: boolean) {
  const first = legs[0], last = legs.at(-1)!;
  if (!first?.from || !last?.to || !first.departure || !Number.isFinite(+first.departure)) return null;
  const [date, time] = swissDateTimeInput(first.departure).split("T");
  const url = new URL("https://www.sbb.ch/en");
  const stops: Stop[] = [];
  for (const leg of legs) for (const end of ["departure", "arrival"] as const) {
    const value = stop(leg, end);
    if (!value) {
      if (legs.length > 1) return null; // Preserve transfers with separate named searches.
      url.searchParams.set("von", first.from); url.searchParams.set("nach", last.to);
      break;
    }
    if (stops.at(-1)?.value !== value.value) stops.push(value);
  }
  if (!url.searchParams.has("von")) {
    url.searchParams.set("stops", JSON.stringify(stops));
    if (stops.length > 2) url.searchParams.set("via", "true");
  }
  url.searchParams.set("date", JSON.stringify(date));
  url.searchParams.set("time", JSON.stringify(time));
  url.searchParams.set("moment", JSON.stringify("DEPARTURE"));
  if (takeBike) url.searchParams.set("attributes", JSON.stringify(["BIKE_TRANSPORT"]));
  if (legs.length === 1) url.searchParams.set("directConnection", "true");
  if (url.href.length > 7500) return null;
  return { url: url.href, from: first.from, to: last.to, departure: first.departure, takeBike,
    services: legs.map(l => l.service).join(" → ") };
}
export function sbbJourneyLinks(legs: TransitLeg[], takeBike = true) {
  const blocks: TransitLeg[][] = []; let current: TransitLeg[] = [];
  const flush = () => { if (current.length) blocks.push(current); current = []; };
  for (const leg of legs) {
    if (leg.mode === "transit") {
      if (current.length && bicycleOnTransitLeg(current[0], takeBike) !== bicycleOnTransitLeg(leg, takeBike)) flush();
      current.push(leg);
    }
    else if (leg.mode !== "walk") flush(); // A cycling break or timed visit is not a rail via.
  }
  flush();
  return blocks.flatMap(block => {
    const carriesBicycle = bicycleOnTransitLeg(block[0], takeBike);
    const through = link(block, carriesBicycle);
    return through ? [through] : block.flatMap(leg => { const single = link([leg], carriesBicycle); return single ? [single] : []; });
  });
}
