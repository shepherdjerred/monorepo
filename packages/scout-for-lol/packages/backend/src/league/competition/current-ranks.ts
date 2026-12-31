import {
  LeaguePuuidSchema,
  RawSummonerLeagueSchema,
  regionToPlatformRoute,
  type LeaguePuuid,
  type Ranks,
} from "@scout-for-lol/data";
import { z } from "zod";
import { riotClient } from "#src/league/api/api.ts";
import type { PlayerWithAccounts } from "#src/league/competition/processors/types.ts";
import { getRank } from "#src/league/model/rank.ts";
import { createLogger } from "#src/logger.ts";
import { withTimeout } from "#src/utils/timeout.ts";

const logger = createLogger("competition-current-ranks");

export type CurrentRanks = {
  /** In the player's account order, without the accounts Riot failed on. */
  byAccount: { puuid: LeaguePuuid; ranks: Ranks }[];
  /** Whether Riot answered for every account. */
  complete: boolean;
};

export type RankLookup = (
  player: Pick<PlayerWithAccounts, "id" | "accounts">,
) => Promise<CurrentRanks>;

/** Ask Riot where each of a player's accounts stands now. */
export const lookUpCurrentRanks: RankLookup = async (player) => {
  const byAccount: CurrentRanks["byAccount"] = [];
  for (const account of player.accounts) {
    try {
      const puuid = LeaguePuuidSchema.parse(account.puuid);
      const rawEntries = await withTimeout(
        // Tracked players' competition standings: realtime, as
        // before this was tagged.
        riotClient.league.byPuuid(
          puuid,
          regionToPlatformRoute(account.region),
          { priority: "realtime" },
        ),
      );
      const entries = z.array(RawSummonerLeagueSchema).parse(rawEntries);
      byAccount.push({
        puuid,
        ranks: {
          solo: getRank(entries, "RANKED_SOLO_5x5"),
          flex: getRank(entries, "RANKED_FLEX_SR"),
          ranked5s: getRank(entries, "RANKED_TEAM_5x5"),
        },
      });
    } catch (error) {
      logger.warn(
        `[Leaderboard] Failed to fetch rank data for player ${player.id.toString()} account ${account.puuid}: ${String(error)}`,
      );
    }
  }
  return { byAccount, complete: byAccount.length === player.accounts.length };
};
