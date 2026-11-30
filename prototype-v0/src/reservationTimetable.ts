export type ReservationTimetableCheck = {
  status: "matched" | "no-match" | "out-of-period" | "unmatched-section" | "ambiguous" | "unavailable";
  source: { title: string; url: string; checked: string };
  edition: string;
  validFrom?: string;
  validThrough?: string;
};
