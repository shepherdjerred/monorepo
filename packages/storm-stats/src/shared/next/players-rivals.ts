import { z } from "zod";
import {
  IsoTimestampSchema,
  PlayerUuidSchema,
  SkinHashFieldSchema,
} from "@shepherdjerred/storm-stats/shared/contract.ts";

/**
 * Who a player fights and plays with. Both lists name only pairs who have each
 * turned the setting on, and the answer is the same empty one whether the
 * viewed player has it off or has nobody to show.
 */
export const PlayerPageRivalsSchema = z.strictObject({
  /** When fights are counted from. The same in every answer. */
  since: IsoTimestampSchema,
  /** Search and Destroy, most fought first. */
  rivals: z.array(
    z.strictObject({
      uuid: PlayerUuidSchema,
      name: z.string(),
      skinHash: SkinHashFieldSchema,
      /** Times the viewed player defeated them. */
      wins: z.number().int().nonnegative(),
      /** Times they defeated the viewed player. */
      losses: z.number().int().nonnegative(),
    }),
  ),
  /** The last 30 days, most hours first. */
  playsMost: z.array(
    z.strictObject({
      uuid: PlayerUuidSchema,
      name: z.string(),
      skinHash: SkinHashFieldSchema,
      hours: z.number().int().positive(),
    }),
  ),
});
export type PlayerPageRivals = z.infer<typeof PlayerPageRivalsSchema>;

export function playerRivalsPath(uuid: string): string {
  return `/api/v1/player-page/${encodeURIComponent(uuid)}/rivals`;
}
