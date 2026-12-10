import { z } from "zod";
import {
  DailyActivityPointSchema,
  DayStringSchema,
  FirstSessionEngagementSchema,
  IsoTimestampSchema,
  NonNegFloatSchema,
  NonNegIntSchema,
  PercentSchema,
  PlayerbaseBreakdownSchema,
  PunchcardCellSchema,
  RetentionCohortRowSchema,
} from "./contract.ts";

export const NEW_PLAYER_JOURNEY_STEP_KEYS = [
  "joined",
  "leftSpawn",
  "brokeBlock",
  "placedBlock",
  "food",
  "logs",
  "craftingTable",
  "cobblestone",
  "stonePickaxe",
  "coal",
  "iron",
  "ironSmelted",
  "ironPickaxe",
  "bedSlept",
  "diamonds",
  "setHome",
  "joinedTown",
] as const;
export type NewPlayerJourneyStepKey =
  (typeof NEW_PLAYER_JOURNEY_STEP_KEYS)[number];

/**
 * Which cohort members count toward a step's denominator:
 * `cohort` (everyone), `journeyTracking` (first seen on/after Spawn Town
 * departure tracking began), or players with the named snapshot row.
 */
export const NEW_PLAYER_JOURNEY_BASES = [
  "cohort",
  "journeyTracking",
  "vanillaStats",
  "resources",
  "worldExtras",
  "gameplay",
] as const;
export type NewPlayerJourneyBasis = (typeof NEW_PLAYER_JOURNEY_BASES)[number];

export const NewPlayerJourneyStepSchema = z.strictObject({
  key: z.enum(NEW_PLAYER_JOURNEY_STEP_KEYS),
  label: z.string().min(1).max(80),
  basis: z.enum(NEW_PLAYER_JOURNEY_BASES),
  reached: NonNegIntSchema,
  eligible: NonNegIntSchema,
  percent: PercentSchema,
});
export type NewPlayerJourneyStep = z.infer<typeof NewPlayerJourneyStepSchema>;

export const NewPlayerJourneyDistributionSchema = z.strictObject({
  /** Cohort players with the source row (vanilla stats or resources). */
  players: NonNegIntSchema,
  median: NonNegFloatSchema,
  p75: NonNegFloatSchema,
});
export type NewPlayerJourneyDistribution = z.infer<
  typeof NewPlayerJourneyDistributionSchema
>;

export const NEW_PLAYER_JOURNEY_WINDOWS = ["30d", "90d", "all"] as const;
export type NewPlayerJourneyWindowKey =
  (typeof NEW_PLAYER_JOURNEY_WINDOWS)[number];

export const NewPlayerJourneyWindowSchema = z.strictObject({
  window: z.enum(NEW_PLAYER_JOURNEY_WINDOWS),
  /** First Pacific day of the cohort window; null for all time. */
  sinceDay: DayStringSchema.nullable(),
  cohortSize: NonNegIntSchema,
  steps: z.array(NewPlayerJourneyStepSchema),
  blocksMined: NewPlayerJourneyDistributionSchema,
  blocksPlaced: NewPlayerJourneyDistributionSchema,
  interactions: NewPlayerJourneyDistributionSchema,
});
export type NewPlayerJourneyWindow = z.infer<
  typeof NewPlayerJourneyWindowSchema
>;

export const NewPlayerJourneySchema = z.strictObject({
  /** Earliest snapshot that reported Spawn Town departure tracking. */
  journeyTrackedSince: IsoTimestampSchema.nullable(),
  windows: z.array(NewPlayerJourneyWindowSchema),
});
export type NewPlayerJourney = z.infer<typeof NewPlayerJourneySchema>;

export const OnlineActivityResponseSchema = z.strictObject({
  generatedAt: IsoTimestampSchema,
  timeZone: z.literal("America/Los_Angeles"),
  dailySeries180d: z.array(DailyActivityPointSchema),
  punchcard: z.array(PunchcardCellSchema),
  calendar730d: z.array(DailyActivityPointSchema),
  playerbaseGroups: PlayerbaseBreakdownSchema,
  retentionCohorts: z.array(RetentionCohortRowSchema),
  firstSessionEngagement: FirstSessionEngagementSchema,
  newPlayerJourney: NewPlayerJourneySchema,
});
export type OnlineActivityResponse = z.infer<
  typeof OnlineActivityResponseSchema
>;
