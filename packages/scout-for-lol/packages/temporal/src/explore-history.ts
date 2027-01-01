import { z } from "zod";
import {
  RiotPuuidSchema,
  ScoutRegionSchema,
  ScoutStageSchema,
  type ScoutStage,
} from "./contracts.ts";

export const ScoutExploreHistoryInputSchema = z.strictObject({
  stage: ScoutStageSchema,
  puuid: RiotPuuidSchema,
  region: ScoutRegionSchema,
  /** Ten-minute UTC bucket: coalesces simultaneous asks but permits refreshes. */
  acquisitionBucket: z.number().int().nonnegative(),
  requestedMatches: z.number().int().min(1).max(100).default(100),
  // Omitted on legacy ranked executions: do not add a default that changes
  // their recorded Activity arguments during Workflow replay.
  matchType: z.enum(["ranked", "normal"]).optional(),
  /**
   * `own_games`: someone's own account, for pages that read tracked games
   * only, so a game held by the crawl alone is imported. Omitted otherwise,
   * for the same reason as `matchType`.
   */
  purpose: z.literal("own_games").optional(),
});
export type ScoutExploreHistoryInput = z.infer<
  typeof ScoutExploreHistoryInputSchema
>;

export const ScoutExploreHistoryResultSchema = z.strictObject({
  requested: z.number().int().nonnegative(),
  found: z.number().int().nonnegative(),
  alreadyAvailable: z.number().int().nonnegative(),
  ingested: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
});
export type ScoutExploreHistoryResult = z.infer<
  typeof ScoutExploreHistoryResultSchema
>;

export function scoutExploreHistoryWorkflowId(
  stage: ScoutStage,
  puuid: string,
  acquisitionBucket: number,
  /** `own_games` fetches more, so a plain import never answers it. */
  kind: {
    matchType?: "ranked" | "normal" | undefined;
    purpose?: "own_games" | undefined;
  } = {},
): string {
  const legacyId = `scout-${stage}-explore-history-${puuid}-${acquisitionBucket.toString()}`;
  const typed = kind.matchType === "normal" ? `${legacyId}-normal` : legacyId;
  return kind.purpose === undefined ? typed : `${typed}-own`;
}
