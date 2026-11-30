/** Non-binding integration estimates; never a production purchase-price claim. */
export const EXPERIMENTAL_FARES_ENABLED: boolean = true;
export const EXPERIMENTAL_FARE_NOTICE = "OJP test fare estimates; confirm the final passenger, bicycle and reservation prices on SBB/CFF.";
export const FACILITY_REUSE_NOTICE = "SBB Trafimage/INSA station facilities and page-derived Graubünden tourism water points are disabled pending reuse permission. OpenStreetMap facilities, swisstopo points and separately licensed SBB parking/timetable data remain available.";
export function facilityReuseAllowed(provider: string): boolean { return !["sbb", "graubuenden"].includes(provider); }
