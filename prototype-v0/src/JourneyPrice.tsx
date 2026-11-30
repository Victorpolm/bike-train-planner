import { fareCardSummary, type FareProfile } from "./fares";
import type { TransitLeg } from "./routing";
import { useOnlineFare } from "./useOnlineFare";

export default function JourneyPrice({
  legs,
  profile,
  takeBikeOnTransit = true,
}: {
  legs: TransitLeg[];
  profile: FareProfile;
  takeBikeOnTransit?: boolean;
}) {
  const online = useOnlineFare(legs, profile, takeBikeOnTransit);
  const summary = fareCardSummary(legs, profile, online.quote, takeBikeOnTransit);
  return (
    <span className="journey-price">
      <b>
        {online.message === "Checking online fare…"
          ? "Checking total price…"
          : summary.price.startsWith("CHF")
            ? `Total · ${summary.price}`
            : summary.price}
      </b>
      <small>{summary.detail}</small>
      {!online.quote && online.message && <small role="status">{online.message}</small>}
    </span>
  );
}
