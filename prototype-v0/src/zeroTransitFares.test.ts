import assert from "node:assert/strict";
import { it } from "node:test";
import { DEFAULT_FARE_PROFILE, fareSummary, fareCardSummary, fareRows, type FareProfile } from "./fares.ts";
import { fareQuery, type OnlineFare } from "./onlineFare.ts";
import { onlineFareRequest } from "./onlineFareClient.ts";
import { priceAmount } from "./priced.ts";
import { sbbJourneyLinks } from "./sbbLinks.ts";
import type { TransitLeg } from "./routing.ts";

const leg = (mode: TransitLeg["mode"], minute: number, bicycleWithTraveller: boolean): TransitLeg => ({
  mode, from: "Start", to: "Stop", departure: new Date(Date.UTC(2026, 10, 26, 8, minute)),
  arrival: new Date(Date.UTC(2026, 10, 26, 8, minute + 2)), bicycleWithTraveller,
  service: mode, serviceName: null, direction: null, departurePlatform: null, arrivalPlatform: null,
});
const actionJourney = [leg("walk", 0, false), leg("stop", 2, true), leg("bike", 4, true),
  leg("stop", 6, false), leg("walk", 8, false)];
const staleQuote: OnlineFare = { status: "quoted", environment: "test", checked: "2026-11-26T07:00:00Z",
  passenger: { chf: 24, product: "Previous train ticket", productId: "125", flexibility: "flexible" },
  bicycle: { chf: 12, product: "Previous bicycle ticket", productId: "125", flexibility: "flexible" } };

it("shows zero public-transport fare for empty, walking, cycling and bicycle-action journeys", () => {
  const profiles: FareProfile[] = [DEFAULT_FARE_PROFILE,
    { ...DEFAULT_FARE_PROFILE, passenger: "half-fare", passValidThrough: "2025-01-01", travelClass: "first" },
    { ...DEFAULT_FARE_PROFILE, passenger: "ga", passValidThrough: "2025-01-01" },
    { ...DEFAULT_FARE_PROFILE, age: 4, organizedGroup: true },
  ];
  for (const legs of [[], [leg("walk", 0, false)], [leg("bike", 0, true)], actionJourney]) {
    for (const profile of profiles) for (const takeBike of [true, false]) {
      const fare = fareSummary(legs, profile, undefined, takeBike);
      assert.equal(fare.passengerChf, 0); assert.equal(fare.bikeChf, 0); assert.equal(fare.reservationChf, 0);
      assert.equal(fare.totalChf, 0); assert.equal(priceAmount(fare.flexibleTotalPrice), 0);
      assert.equal(fare.takeBikeOnTransit, false); assert.equal(fare.prohibited, false);
      assert.match(fare.passenger, /No public transport ticket/);
      assert.equal(fare.passengerComparison.cheaperAlternatives.length, 0);
      const card = fareCardSummary(legs, profile, undefined, takeBike);
      assert.match(card.price, /^CHF 0\.00/); assert.doesNotMatch(card.price + card.detail, /quote|Price to check/);
      assert.deepEqual(fareRows(legs, profile, undefined, takeBike).rows.map(row => [row.label, row.value]), [["Passenger", "CHF 0.00"]]);
      assert.equal(fareQuery(legs, profile, takeBike), null);
      assert.deepEqual(onlineFareRequest(legs, profile, takeBike), { key: "", past: false });
      assert.deepEqual(sbbJourneyLinks(legs, takeBike), []);
    }
  }
});

it("ignores a retained transit quote after an action journey loses all transit legs", () => {
  const fare = fareSummary(actionJourney, DEFAULT_FARE_PROFILE, staleQuote);
  assert.equal(fare.totalChf, 0); assert.equal(fare.passengerChf, 0);
  assert.equal(fare.online, undefined); assert.equal(fare.estimated, false);
  assert.equal(fare.passengerEstimated, false);
  assert.doesNotMatch(fareCardSummary(actionJourney, DEFAULT_FARE_PROFILE, staleQuote).price, /estimated|quote/);
});

it("keeps unknown-mode and unpriced public-transport journeys unknown", () => {
  for (const legs of [[leg("unknown", 0, false)], [...actionJourney, leg("unknown", 10, false)], [leg("transit", 0, false)]]) {
    const fare = fareSummary(legs, DEFAULT_FARE_PROFILE);
    assert.equal(fare.passengerChf, null); assert.equal(fare.totalChf, null);
    assert.equal(fareCardSummary(legs, DEFAULT_FARE_PROFILE).price, "Total needs a fare quote");
  }
  assert.equal(fareSummary([leg("unknown", 0, false)], DEFAULT_FARE_PROFILE, staleQuote).totalChf, null);
});
