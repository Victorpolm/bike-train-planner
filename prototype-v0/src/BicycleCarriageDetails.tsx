import { freshFormation } from "./formation";
import type { FareProfile } from "./fares";
import InfoDisclosure from "./InfoDisclosure";
import { useEffect, useRef, useState } from "react";
import { carriageForLeg, isBicycleAttribute } from "./bicycleCarriage";
import { applyRealtimeService } from "./realtimeService";
import { bicycleStatus } from "./bicycleStatus";
import BicycleServiceStatus from "./ui/BicycleServiceStatus";
import { checkOjpTripInfo } from "./ojpClient";
import type { BicycleEvidence } from "./bicyclePermission";
import type { OjpDetails } from "./ojp";
import type { TransitLeg } from "./routing";

export type EvidenceUpdate = (leg: TransitLeg, evidence: BicycleEvidence) => void;
const requirement = (value: string) =>
  value === "required"
    ? "Required"
    : value === "not-required"
      ? "Not required"
      : "Ticket requirement not verified for this service";

export default function BicycleCarriageDetails({
  leg,
  onEvidence,
  profile,
}: {
  leg: TransitLeg;
  profile?: FareProfile;
  onEvidence?: EvidenceUpdate;
}) {
  const [detail, setDetail] = useState<OjpDetails | null>(null);
  const [status, setStatus] = useState<"idle" | "loading" | "checked" | "failed">("idle");
  const latest = useRef({ leg, onEvidence });
  latest.current = { leg, onEvidence };
  const ref = leg.ojp;
  const key = ref
    ? JSON.stringify([
        ref.journeyRef,
        ref.operatingDay,
        ref.fromRef,
        ref.toRef,
        ref.departure,
        ref.arrival,
      ])
    : "";
  useEffect(() => {
    let active = true;
    setDetail(null);
    if (!ref) {
      setStatus("idle");
      return;
    }
    setStatus("loading");
    void checkOjpTripInfo(ref).then(
      (result) => {
        if (!active) return;
        setDetail(result);
        setStatus("checked");
        const { leg: current, onEvidence: update } = latest.current;
        const updated = applyRealtimeService(current, result);
        if (updated.bicycleEvidence) update?.(updated, updated.bicycleEvidence);
      },
      () => {
        if (active) setStatus("failed");
      },
    );
    return () => {
      active = false;
    };
    // The dated segment, rather than a freshly rendered object, identifies the request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const displayLeg = detail ? applyRealtimeService(leg, detail) : leg;
  const rule = carriageForLeg(displayLeg, profile),
    prohibited = rule.permission === "prohibited";
  const displayStatus = bicycleStatus(displayLeg, profile);
  const notes = [
    ...new Set(
      [
        ...(leg.ojp?.attributes ?? []),
        ...(leg.bicycleAttributes ?? []),
        ...(detail?.rule.attributes ?? []),
      ]
        .filter(isBicycleAttribute)
        .map((a) => a.text.trim())
        .filter(Boolean),
    ),
  ];
  return (
    <div className={`bicycle-carriage permission-${rule.permission}`}>
      <BicycleServiceStatus leg={displayLeg} profile={profile} />
      <p>{displayStatus.explanation}</p>
      {displayStatus.reservationIssue && rule.permission !== "confirmed" && (
        <p>{displayStatus.reservationIssue.message}</p>
      )}
      {displayStatus.reservationBasis && <p>{displayStatus.reservationBasis.explanation}</p>}
      <p className="carriage-source">
        {leg.service} · {leg.from} → {leg.to}
        {leg.departure &&
          " · " +
            leg.departure.toLocaleString("en-GB", {
              timeZone: "Europe/Zurich",
              dateStyle: "medium",
              timeStyle: "short",
            })}
      </p>
      {prohibited ? (
        <p>
          A restriction applies to this service and boarded segment. Use a different permitted
          service or cycling connection.
        </p>
      ) : (
        <>
          <dl>
            <div>
              <dt>Bike ticket or pass</dt>
              <dd>{requirement(rule.bikeTicket)}</dd>
            </div>
            <div>
              <dt>Bike-space reservation</dt>
              <dd>{displayStatus.reservation}</dd>
            </div>
            <div>
              <dt>Available bicycle space</dt>
              <dd>
                Not confirmed.
                {rule.capacity?.subjectToSpace && " Carriage is subject to available space."}
                {rule.capacity?.wheelchairPriority &&
                  rule.capacity?.pushchairPriority &&
                  " Wheelchairs and pushchairs have priority."}
              </dd>
            </div>
          </dl>
          {rule.bikeTicket === "required" && (
            <p>
              Have a valid bicycle ticket or pass as well as your own travel ticket. Check the
              operator’s fare exemptions.
            </p>
          )}
          {rule.bikeReservation === "required" && (
            <p className="reservation-required">
              {displayStatus.reservationApplicability === "conditional"
                ? "First confirm that this departure accepts your bicycle. If it does, reserve a bicycle space before boarding."
                : "Reserve a bicycle space before boarding."}{" "}
              A bike ticket alone does not include this reservation.
            </p>
          )}
        </>
      )}
      {rule.permission === "confirmed" &&
        rule.evidence?.conditions.map((note) => <p key={note}>{note}</p>)}
      {rule.evidence?.formation && (
        <p className="carriage-source">
          {freshFormation(rule.evidence.formation)
            ? rule.evidence.formation.message
            : "The formation check has expired. Refresh this service to recheck its bicycle coaches."}
          {freshFormation(rule.evidence.formation) &&
            !!rule.evidence.formation.coaches?.length &&
            ` Bicycle coach${rule.evidence.formation.coaches.length > 1 ? "es" : ""}: ${rule.evidence.formation.coaches.join(", ")}.`}
        </p>
      )}
      <InfoDisclosure label="Sources and operator guidance">
        {rule.permission !== "confirmed" && !!rule.evidence?.conditions.length && (
          <details>
            <summary>Provider evidence — carriage restrictions above take precedence</summary>
            {rule.evidence.conditions.map((note) => (
              <p key={note}>{note}</p>
            ))}
          </details>
        )}
        {rule.evidence?.reservationTimetable && (
          <p className="carriage-source">
            Reservation timetable edition {rule.evidence.reservationTimetable.edition}
            {rule.evidence.reservationTimetable.validFrom &&
              rule.evidence.reservationTimetable.validThrough &&
              ` · covers ${rule.evidence.reservationTimetable.validFrom} through ${rule.evidence.reservationTimetable.validThrough}`}
            . This imported index records reservation requirements; an absent match is not an
            exemption.
          </p>
        )}
        {rule.evidence?.formation && (
          <p>
            <a href={rule.evidence.formation.source} target="_blank" rel="noreferrer">
              Train formation evidence
            </a>{" "}
            · checked {new Date(rule.evidence.formation.checked).toLocaleTimeString("en-GB")}
          </p>
        )}
        {rule.evidence?.basis === "ojp-filter" && (
          <p>
            OJP returned this dated service with bicycle transport enabled. Ticket and reservation
            conditions are assessed separately using dated notes and applicable rules.
          </p>
        )}
        {rule.evidence && (
          <p className="carriage-source">
            <a href={rule.evidence.source.url} target="_blank" rel="noreferrer">
              {rule.evidence.source.title}
            </a>{" "}
            · checked {new Date(rule.evidence.source.checked).toLocaleDateString("en-GB")}
          </p>
        )}
        {rule.permissionSource && (
          <p className="carriage-source">
            {prohibited ? "Restriction source: " : "Access verified against "}
            <a href={rule.permissionSource.url} target="_blank" rel="noreferrer">
              {rule.permissionSource.title}
            </a>{" "}
            for this operator and service type · reviewed {rule.permissionSource.checked}
          </p>
        )}
        {!prohibited && rule.ticketSource && (
          <p className="carriage-source">
            Ticket guidance:{" "}
            <a href={rule.ticketSource.url} target="_blank" rel="noreferrer">
              {rule.ticketSource.title}
            </a>{" "}
            · reviewed {rule.ticketSource.checked}
          </p>
        )}
        {!prohibited && rule.reservationSource && (
          <p className="carriage-source">
            <a href={rule.reservationSource.url} target="_blank" rel="noreferrer">
              {rule.reservationSource.title}
            </a>{" "}
            · reviewed {rule.reservationSource.checked}
          </p>
        )}
        {!prohibited && rule.bookingUrl && (
          <p>
            <a href={rule.bookingUrl} target="_blank" rel="noreferrer">
              Operator ticket and reservation instructions ↗
            </a>
          </p>
        )}
        {notes.length > 0 && (
          <details>
            <summary>Original provider notes</summary>
            <ul>
              {notes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          </details>
        )}
        {rule.guidance.length > 0 && rule.policySource && (
          <div className="operator-guidance">
            <p>
              <strong>General operator guidance</strong>
            </p>
            <ul>
              {rule.guidance
                .filter((note) => note.trim())
                .map((note) => (
                  <li key={note}>{note}</li>
                ))}
            </ul>
            <a href={rule.policySource.url} target="_blank" rel="noreferrer">
              {rule.policySource.title}
            </a>
          </div>
        )}
      </InfoDisclosure>
      <p className="carriage-check" role="status">
        {status === "loading"
          ? "Checking this service’s detailed conditions…"
          : status === "checked"
            ? "Service details checked for your boarded segment."
            : status === "failed"
              ? "Detailed conditions could not be refreshed. The available timetable information is shown above."
              : prohibited
                ? "The published restriction applies to this service."
                : rule.permission === "confirmed" &&
                    rule.bikeTicket !== "unknown" &&
                    rule.bikeReservation !== "unknown"
                  ? "Follow the published conditions above before boarding."
                  : "The unresolved item is identified above; service details and applicable published rules are used when available."}
      </p>
    </div>
  );
}
