/**
 * Whether a new competition could ever get a result.
 *
 * League Classic queues are either ones Riot publishes no finished game for,
 * or limited runs that have ended, so a Classic competition made today would
 * stay empty. It is read from the queue tables and the server's Scout Client
 * flag, so the refusal lifts by itself when either changes.
 */

import {
  isQueueCurrentlyAvailable,
  queueHasPostMatchData,
  queueMatchesGameVariant,
  QueueTypeSchema,
  type CompetitionGameVariant,
  type DiscordGuildId,
} from "@scout-for-lol/data";
import { isPolicyEnabled } from "#src/configuration/flags.ts";

export const CLASSIC_UNSCORABLE_MESSAGE =
  "Riot doesn't publish League Classic results, so Scout can't score this.";

export type UnscorableCompetition = {
  kind: "results_unavailable";
  message: string;
};

/**
 * Why this server cannot start a competition of this version, or `null`.
 * Only for creating one: existing competitions and edits are left alone.
 */
export async function refuseUnscorableCompetition(params: {
  guildId: DiscordGuildId;
  gameVariant: CompetitionGameVariant;
  now?: Date;
}): Promise<UnscorableCompetition | null> {
  if (params.gameVariant !== "CLASSIC") return null;
  const playable = QueueTypeSchema.options.filter(
    (queue) =>
      queueMatchesGameVariant(queue, params.gameVariant) &&
      isQueueCurrentlyAvailable(queue, params.now),
  );
  const refusal: UnscorableCompetition = {
    kind: "results_unavailable",
    message: CLASSIC_UNSCORABLE_MESSAGE,
  };
  if (playable.length === 0) return refusal;
  if (playable.some((queue) => queueHasPostMatchData(queue))) return null;
  // The Scout Client can send in the results Riot withholds.
  const uploads = await isPolicyEnabled("scout_client_ingestion", {
    server: params.guildId,
  });
  return uploads ? null : refusal;
}
