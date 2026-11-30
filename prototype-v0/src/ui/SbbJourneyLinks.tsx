import { sbbJourneyLinks, sbbProfileChecklist } from "../sbbLinks";
import type { TransitLeg } from "../routing";
import { swissDateTimeInput } from "../departure";
import type { FareProfile } from "../fares";
import { bicycleOnTransitLeg } from "../bicycleAvailability";

export default function SbbJourneyLinks({
  legs,
  takeBike,
  profile,
  explain = false,
}: {
  legs: TransitLeg[];
  takeBike: boolean;
  profile?: FareProfile;
  explain?: boolean;
}) {
  const links = sbbJourneyLinks(legs, takeBike);
  if (!links.length) return null;
  const carriesBicycle = legs.some((leg) => bicycleOnTransitLeg(leg, takeBike));
  const mixedPossession =
    carriesBicycle &&
    legs.some((leg) => leg.mode === "transit" && !bicycleOnTransitLeg(leg, takeBike));
  return (
    <div className="sbb-journey-links">
      {links.map((link, i) => (
        <div className="sbb-purchase-section" key={link.url + i}>
          <a
            href={link.url}
            target="_blank"
            rel="noopener noreferrer"
            title={`${link.from} → ${link.to} · ${link.services}. Stops and departure prefilled; confirm the connection in SBB.`}
          >
            {links.length === 1 ? "Buy tickets on SBB/CFF ↗" : `Buy section ${i + 1} on SBB/CFF ↗`}
          </a>
          {explain && (
            <small>
              {link.from} → {link.to} · {swissDateTimeInput(link.departure).replace("T", " ")} ·{" "}
              {link.services} · {link.takeBike ? "with bicycle" : "passenger only"}
            </small>
          )}
        </div>
      ))}
      <small className="sbb-purchase-hint">
        Profile to confirm in SBB (not transferred): {sbbProfileChecklist(profile, carriesBicycle)}.
        {mixedPossession && " Add the bicycle only for the transport sections taken with it."}
      </small>
      {!explain && (
        <small className="sbb-purchase-hint">
          Confirm the connection and passenger discount
          {carriesBicycle ? "; add your bicycle in SBB for the sections taken with it" : ""}.
        </small>
      )}
      {explain && (
        <p className="plan-note">
          Stops and departure time are prefilled
          {carriesBicycle
            ? mixedPossession
              ? ", with the bicycle filter only for sections taken with your bicycle"
              : ", with the bicycle filter"
            : ""}
          . Confirm the connection and your passenger discount in SBB.
          {carriesBicycle && (
            <>
              {" "}
              In <strong>Edit passengers</strong>, add your bicycle. Check that your passenger
              ticket, bicycle ticket and any required bicycle-space reservation are included. The
              bicycle filter does not add tickets or reserve space.
            </>
          )}
          {links.length > 1 ? " Each link covers a separate transport section." : ""} Some
          operators' tickets may need a separate purchase.
        </p>
      )}
    </div>
  );
}
