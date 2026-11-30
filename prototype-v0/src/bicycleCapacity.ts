/** A carriage condition, never a measurement of remaining bicycle spaces. */
export type BicycleCapacity = {
  subjectToSpace: true;
  wheelchairPriority?: true;
  pushchairPriority?: true;
};
export function mergeBicycleCapacity(a?: BicycleCapacity, b?: BicycleCapacity): BicycleCapacity | undefined {
  return a || b ? { ...a, ...b, subjectToSpace: true } : undefined;
}
