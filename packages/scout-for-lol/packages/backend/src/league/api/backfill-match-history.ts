import { riotClient } from "#src/league/api/api.ts";
import { type LeaguePuuid, platformToRegionalRoute } from "@scout-for-lol/data";
import { z } from "zod";
import { updateLastMatchTime } from "#src/database/account-cursors.ts";
import {
  getRecentMatchIds,
  type MatchHistoryTarget,
} from "#src/league/api/match-history.ts";
import { createLogger } from "#src/logger.ts";
import { withTimeout } from "#src/utils/timeout.ts";

const logger = createLogger("api-backfill-match-history");

/**
 * Backfill the lastMatchTime for a newly added player.
 *
 * This fetches the player's most recent match and updates their lastMatchTime
 * in the database. This helps prevent newly added players from being stuck on
 * the 1-minute polling interval when they may be inactive.
 *
 * @param player - Player configuration entry with puuid and region
 * @param puuid - Player's PUUID for database update
 * @returns The timestamp of the most recent match, or undefined if no matches found
 */
export async function backfillLastMatchTime(
  player: MatchHistoryTarget,
  puuid: LeaguePuuid,
): Promise<Date | undefined> {
  const playerPuuid =
    "puuid" in player ? player.puuid : player.league.leagueAccount.puuid;
  const playerRegion =
    "region" in player ? player.region : player.league.leagueAccount.region;
  const playerAlias = "alias" in player ? player.alias : playerPuuid;

  logger.info(
    `🔄 Backfilling match history for ${playerAlias} (${playerPuuid})`,
  );

  try {
    // Fetch most recent match ID
    const recentMatchIds = await getRecentMatchIds(player, 1, "backfill");

    if (!recentMatchIds || recentMatchIds.length === 0) {
      logger.info(
        `ℹ️  No match history found for ${playerAlias}, will use MAX polling interval`,
      );
      return undefined;
    }

    const mostRecentMatchId = recentMatchIds[0];
    if (!mostRecentMatchId) {
      logger.info(
        `ℹ️  No match history found for ${playerAlias}, will use MAX polling interval`,
      );
      return undefined;
    }

    logger.info(
      `📜 Most recent match ID for ${playerAlias}: ${mostRecentMatchId}`,
    );

    // Fetch match details to get game creation time
    const regionalRoute = platformToRegionalRoute(playerRegion);
    const rawMatch = await withTimeout(
      riotClient.match.get(mostRecentMatchId, regionalRoute, {
        priority: "backfill",
      }),
    );
    const matchData = z
      .object({
        info: z.object({
          gameCreation: z.number(),
        }),
      })
      .parse(rawMatch);
    const gameCreationTime = new Date(matchData.info.gameCreation);

    logger.info(
      `✅ Found most recent match for ${playerAlias} at ${gameCreationTime.toISOString()}`,
    );

    // Update the database
    await updateLastMatchTime(puuid, gameCreationTime);

    return gameCreationTime;
  } catch (error) {
    logger.error(
      `❌ Error backfilling match history for ${playerAlias}:`,
      error,
    );
    return undefined;
  }
}
