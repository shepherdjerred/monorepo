import {
  canonicalMatchCreatedAt,
  rankForQueue,
  type CanonicalMatch,
  type Player,
  type Rank,
  type RankedQueueType,
} from "@scout-for-lol/data";
import type { PostmatchRankChanges } from "#src/dares/lifecycle/dare-rank-capture.ts";
import { prisma, type ExtendedPrismaClient } from "#src/database/index.ts";
import { loadLpChanges } from "#src/league/model/lp-changes.ts";
import { captureOrReuseMatchRankHistory } from "#src/league/model/rank-history.ts";

type ReportRanks = { before: Rank | undefined; after: Rank | undefined };

/** Record each player's rank after the game, unless it already was. */
async function captureRanks(
  input: {
    players: readonly Player[];
    matchData: CanonicalMatch;
    queue: RankedQueueType;
  },
  prismaClient: ExtendedPrismaClient,
): Promise<PostmatchRankChanges> {
  const { players, matchData, queue } = input;
  const captured = await Promise.all(
    players.map(async (player) => {
      const { puuid } = player.config.league.leagueAccount;
      const ranks = await captureOrReuseMatchRankHistory({
        matchId: matchData.metadata.matchId,
        puuid,
        queueType: queue,
        currentRank: rankForQueue(player.ranks, queue),
        matchGameCreationTimestamp: canonicalMatchCreatedAt(matchData),
        matchGameEndTimestamp: matchData.info.gameEndTimestamp,
        prismaClient,
      });
      return [puuid, ranks] as const;
    }),
  );
  return new Map(captured);
}

/**
 * The ranks a report shows for a ranked game, by PUUID.
 *
 * `before` is the rank the game's LP change runs from, not the one stored with
 * the record, so the report states the same change as every page. It is absent
 * when the change is not known, and the report then shows only the new rank.
 */
export async function matchReportRanks(
  input: {
    players: readonly Player[];
    matchData: CanonicalMatch;
    queue: RankedQueueType;
    captured?: PostmatchRankChanges | undefined;
  },
  prismaClient: ExtendedPrismaClient = prisma,
): Promise<Map<string, ReportRanks>> {
  const { matchData, players, queue } = input;
  const captured = input.captured ?? (await captureRanks(input, prismaClient));
  const endedAt = new Date(matchData.info.gameEndTimestamp);
  const games = await loadLpChanges(
    {
      puuids: [
        ...new Set(
          players.map((player) => player.config.league.leagueAccount.puuid),
        ),
      ],
      queues: [queue],
      from: endedAt,
      to: endedAt,
    },
    prismaClient,
  );
  const previousRanks = new Map<string, Rank | null>(
    games
      .filter((game) => game.matchId === matchData.metadata.matchId)
      .map((game) => [game.puuid, game.previousRank]),
  );
  return new Map(
    [...captured].map(([puuid, { after }]) => [
      puuid,
      { before: previousRanks.get(puuid) ?? undefined, after },
    ]),
  );
}
