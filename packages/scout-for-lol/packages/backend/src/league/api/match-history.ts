import { riotClient } from "#src/league/api/api.ts";
import type { RiotPriority } from "#src/league/api/client/rate-budget-scope.ts";
import {
  type LeaguePuuid,
  type PlayerConfigEntry,
  type Region,
  type RiotMatchId,
  RiotMatchIdSchema,
  platformToRegionalRoute,
} from "@scout-for-lol/data";
import { z } from "zod";
import { createLogger } from "#src/logger.ts";
import { callRiotOrUndefined } from "#src/league/api/riot-call.ts";

const logger = createLogger("api-match-history");

export type MatchHistoryTarget =
  | PlayerConfigEntry
  | { readonly puuid: LeaguePuuid; readonly region: Region };

/**
 * Fetch recent match IDs for a player
 * Returns up to `count` most recent match IDs
 */
export async function getRecentMatchIds(
  player: MatchHistoryTarget,
  count = 5,
  // Match-history polling for tracked players is the realtime path.
  priority: RiotPriority = "realtime",
): Promise<RiotMatchId[] | undefined> {
  const playerPuuid =
    "puuid" in player ? player.puuid : player.league.leagueAccount.puuid;
  const playerRegion =
    "region" in player ? player.region : player.league.leagueAccount.region;
  const playerLabel = "alias" in player ? player.alias : playerPuuid;

  logger.info(
    `📜 Fetching recent match IDs for player: ${playerLabel} (${playerPuuid}) in region ${playerRegion}`,
  );

  const regionalRoute = platformToRegionalRoute(playerRegion);

  return callRiotOrUndefined(
    {
      source: "match-history",
      schema: z.array(RiotMatchIdSchema),
      context: { puuid: playerPuuid, region: playerRegion },
      bugsink: true,
    },
    () =>
      riotClient.match.list(
        playerPuuid,
        regionalRoute,
        { count },
        { priority },
      ),
  );
}

export type FilterResult = {
  matchIds: RiotMatchId[];
  gapDetected: boolean;
};

/**
 * Filter out match IDs that have already been processed
 * Returns only new matches that come after the lastProcessedMatchId
 * When lastProcessedMatchId is not found in recent history, sets gapDetected: true
 */
export function filterNewMatches(
  matchIds: RiotMatchId[],
  lastProcessedMatchId?: RiotMatchId | null,
): FilterResult {
  if (matchIds.length === 0) {
    return { matchIds: [], gapDetected: false };
  }

  if (!lastProcessedMatchId) {
    // If no last processed match, return the most recent match only to avoid spam
    return { matchIds: matchIds.slice(0, 1), gapDetected: false };
  }

  // Find the index of the last processed match
  const lastProcessedIndex = matchIds.indexOf(lastProcessedMatchId);

  if (lastProcessedIndex === -1) {
    // Last processed match not found in recent history
    // This could happen if player played many games since last check (downtime gap)
    logger.info(
      `⚠️  Last processed match ${lastProcessedMatchId} not found in recent history, gap detected`,
    );
    return { matchIds, gapDetected: true };
  }

  if (lastProcessedIndex === 0) {
    // Last processed match is the most recent, no new matches
    return { matchIds: [], gapDetected: false };
  }

  // Return all matches that come before the last processed match in the array
  // (newer matches have lower indices since the API returns them in descending
  // order). Process the discovered batch oldest-first so bounded Dare evidence
  // is captured in its canonical chronological order before finality is tested.
  return {
    matchIds: matchIds.slice(0, lastProcessedIndex).reverse(),
    gapDetected: false,
  };
}
