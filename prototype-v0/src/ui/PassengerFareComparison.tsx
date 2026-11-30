import type { fareSummary } from "../fares";
import PriceValue from "./PriceValue";

type Comparison = ReturnType<typeof fareSummary>["passengerComparison"];

export default function PassengerFareComparison({ comparison }: { comparison: Comparison }) {
  const { baseline, selected, cheaperAlternatives, savingChf } = comparison;
  if (!baseline.known || !selected.known || savingChf === null || savingChf <= 0) return null;
  const estimated =
    baseline.offer.provenance.environment === "test" ||
    selected.offer.provenance.environment === "test";
  const otherOffers = cheaperAlternatives.filter((price) => price !== selected);
  return (
    <div className="passenger-fare-comparison">
      <p>
        <strong>
          {estimated ? "Estimated saving" : "Passenger saving"}: CHF {savingChf.toFixed(2)}
        </strong>{" "}
        with {selected.offer.product.name}, compared with the baseline passenger fare for this
        journey. Bicycle tickets and reservations are separate.
      </p>
      <details>
        <summary>Compare with the baseline ticket</summary>
        <p>
          <strong>Baseline passenger ticket</strong>
        </p>
        <PriceValue price={baseline} />
        {otherOffers.length > 0 && (
          <>
            <p>Other checked passenger tickets below the baseline:</p>
            <ul>
              {otherOffers.map((price, index) => (
                <li key={price.known ? `${price.offer.product.id}-${index}` : index}>
                  <PriceValue price={price} />
                </li>
              ))}
            </ul>
          </>
        )}
        <p>
          Compare the ticket conditions before buying. These are the eligible offers checked for
          this journey; other deals may be available on SBB/CFF.
        </p>
      </details>
    </div>
  );
}
