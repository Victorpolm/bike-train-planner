/** One journey-level allowance, shared by every selected optimization.
 * Reference duration excludes waiting at the origin before the feasible start. */
export const JOURNEY_ALLOWANCE = { fraction: .25, maximumMinutes: 120 } as const;
export const journeyAllowance = (referenceMinutes: number) => Number.isFinite(referenceMinutes)
  ? Math.min(JOURNEY_ALLOWANCE.maximumMinutes, Math.max(0, referenceMinutes) * JOURNEY_ALLOWANCE.fraction) : 0;
