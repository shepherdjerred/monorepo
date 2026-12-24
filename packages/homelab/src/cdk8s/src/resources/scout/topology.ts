export type Stage = "prod" | "beta";

/** Hosted stages always run separate application, gateway and activity roles. */
export const SCOUT_STAGES = [
  "beta",
  "prod",
] as const satisfies readonly Stage[];
