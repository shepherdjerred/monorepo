import { z } from "zod";
import { LeaguePuuidSchema } from "#src/model/riot/league-account.ts";
import { RankSchema, RankedQueueTypeSchema } from "#src/model/riot/rank.ts";

/**
 * Rank data for snapshot - captures tier, division, and LP for solo/flex
 *
 * Uses existing RankSchema for consistency and to leverage existing utilities:
 * - tier: lowercase enum ("iron", "bronze", "gold", etc.)
 * - division: numeric 1-4 (4=IV, 3=III, 2=II, 1=I)
 * - lp: league points (0-100 for most ranks, unlimited for Master+)
 * - wins/losses: included for additional statistics
 *
 * Note: When fetching from Riot API, convert:
 * - API tier "GOLD" → "gold"
 * - API rank "II" → division 2
 */
export type RankSnapshotData = z.infer<typeof RankSnapshotDataSchema>;
export const RankSnapshotDataSchema = z.object({
  solo: RankSchema.optional(),
  flex: RankSchema.optional(),
  ranked5s: RankSchema.optional(),
  /** The account the ranks are from. A climb is measured on one account. */
  puuid: LeaguePuuidSchema.optional(),
  /**
   * The ladders of a climb that a rank reset stopped: when the rank above was
   * last known to stand, and the day of a reset that was only for some players.
   */
  held: z
    .partialRecord(
      RankedQueueTypeSchema,
      z.object({ at: z.iso.datetime(), resetDay: z.string().optional() }),
    )
    .optional(),
  /**
   * Riot never said where the player stood at the end, and no recorded game
   * does either. An empty snapshot without this is a player who was unranked.
   */
  unrecorded: z.literal(true).optional(),
});
