import { useMemo } from "react";
import type { SearchSession } from "../api";
import type { ModelMode } from "../model";
import { explainEmptyResults } from "../emptyResults";

export default function EmptyResults({
  session,
  mode,
}: {
  session: SearchSession;
  mode: ModelMode;
}) {
  const reasons = useMemo(
    () =>
      explainEmptyResults({
        ...session,
        mode,
        incomplete:
          session.searchIncomplete || session.baseline.limited || session.extended?.limited,
        failures: [
          ...(session.cyclingClient?.failureKinds ?? []),
          ...(session.client.failures || session.walkingClient?.warnings.size ? ["service"] : []),
        ],
        passengerJourneys: (mode === "extended"
          ? (session.allTransit?.extended ?? session.allTransit?.baseline)
          : session.allTransit?.baseline
        )?.journeys,
      }),
    [session, mode],
  );
  return (
    <div className="empty-results" role="status">
      <strong>No public-transport journey found with these settings</strong>
      {reasons.map((reason) => (
        <p key={reason.code}>
          <strong>{reason.title}.</strong> {reason.detail}
        </p>
      ))}
      <p>
        These explanations concern the paths and connections checked. They are not proof that no
        other journey exists.
      </p>
    </div>
  );
}
