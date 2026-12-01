import InlineHelp from "./InlineHelp";
import type { ParkedBicycle } from "../savedJourneys";
import { parkingAssessment } from "../parkingSuitability";
import { safePublicLink } from "../amenityLocation";
const date = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Zurich",
  dateStyle: "medium",
  timeStyle: "short",
});
export default function BicycleStatus({
  parked,
  busy,
  notice,
  onRecordHere,
  onReturn,
  onCollected,
}: {
  parked: ParkedBicycle | null;
  busy: boolean;
  notice: string;
  onRecordHere: () => void;
  onReturn: () => void;
  onCollected: () => void;
}) {
  const assessment = parked?.facility
    ? parkingAssessment(parked.facility, {
        arrival: parked.parkedAt,
        retrieval: parked.collectionAt ?? new Date(),
        radiusKm: 2,
        preferFrame: false,
        preferCovered: false,
        requireFree: false,
        requireOpen: false,
        allowConditional: true,
      })
    : null;
  return (
    <details className="bicycle-status" open={!!parked}>
      <summary>{parked ? "Bicycle parked" : "Bicycle parking"}</summary>
      {parked ? (
        <>
          <p>
            <strong>{parked.place.label}</strong>
          </p>
          <p>
            Recorded {date.format(parked.parkedAt)}.
            {parked.collectionAt && ` Intended collection: ${date.format(parked.collectionAt)}.`}
          </p>
          <div className="preference-heading">
            Bicycle collection
            <InlineHelp
              label="About returning to your parked bicycle"
              text="Searches use walking and passenger public transport until you confirm collection. Walking has no separate duration cap. Your cycling preferences resume afterwards. The return targets your recorded point; confirm the real entrance and collection conditions locally."
            />
          </div>
          {assessment?.reasons.map((w) => (
            <p className="notice" key={w}>
              {w}
            </p>
          ))}
          {assessment?.warnings.map((w) => (
            <p key={w}>{w}</p>
          ))}
          {parked.facility?.fee == null && (
            <p>Parking price unknown; check payment conditions locally.</p>
          )}
          {parked.facility?.fee === true && (
            <p>A parking fee is mapped; it is not included in transport ticket prices.</p>
          )}
          {parked.facility?.url && (
            <a href={safePublicLink(parked.facility.url)} target="_blank" rel="noreferrer">
              Parking source / entry details ↗
            </a>
          )}
          <div className="saved-journey-actions">
            <button type="button" disabled={busy} onClick={onReturn}>
              Plan return to bicycle
            </button>
            <button type="button" disabled={busy} onClick={onCollected}>
              I have collected my bicycle
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="preference-heading">
            Remember a parking place
            <InlineHelp
              label="How to remember bicycle parking"
              text="At a mapped parking place, choose ‘I’ve parked here’. You can also record your current location after parking."
            />
          </div>
          <button type="button" disabled={busy} onClick={onRecordHere}>
            I’ve parked here · use my location
          </button>
        </>
      )}
      {notice && <p role="status">{notice}</p>}
    </details>
  );
}
