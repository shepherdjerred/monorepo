import {
  canonicalMatchCreatedAt,
  rankForQueue,
  type CanonicalMatch,
  type Player,
  type Rank,
  type RankedQueueType,
} from "@scout-for-lol/data";
import type { PostmatchRankChanges } from "#src/dares/lifecycle/dare-rank-capture.ts";
import * as Sentry from "@sentry/bun";
import { prisma, type ExtendedPrismaClient } from "#src/database/index.ts";
import { loadLpChanges } from "#src/league/model/lp-changes.ts";
import { UnreadableRankError } from "#src/report-lake/rank-changes/rank-change-rows.ts";
import { captureOrReuseMatchRankHistory } from "#src/league/model/rank-history.ts";
import { createLogger } from "#src/logger.ts";

const logger = createLogger("match-report-ranks");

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

/** A report is worth more on time than with its LP, so the lookup may not hang. */
const LP_LOOKUP_LIMIT_MS = 3000;

/**
 * The rank each player's LP change in this game runs from. When the database
 * does not answer the report goes out without it: the error is reported, not
 * thrown. A stored rank nobody can read is thrown as well, because it is
 * Scout's own data that has to be repaired; the error names its record.
 */
async function previousRanks(
  input: {
    players: readonly Player[];
    matchData: CanonicalMatch;
    queue: RankedQueueType;
  },
  prismaClient: ExtendedPrismaClient,
): Promise<ReadonlyMap<string, Rank | null>> {
  const { matchId } = input.matchData.metadata;
  const endedAt = new Date(input.matchData.info.gameEndTimestamp);
  const puuids = new Set(
    input.players.map((player) => player.config.league.leagueAccount.puuid),
  );
  try {
    const games = await prismaClient.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT set_config('statement_timeout', ${LP_LOOKUP_LIMIT_MS.toString()}, true)`;
        return await loadLpChanges(
          {
            puuids: [...puuids],
            queues: [input.queue],
            from: endedAt,
            to: endedAt,
          },
          tx,
        );
      },
      { maxWait: LP_LOOKUP_LIMIT_MS, timeout: 2 * LP_LOOKUP_LIMIT_MS },
    );
    return new Map(
      games
        .filter((game) => game.matchId === matchId)
        .map((game) => [game.puuid, game.previousRank]),
    );
  } catch (error) {
    logger.error(`No LP change for the report on ${matchId}:`, error);
    Sentry.captureException(error, {
      tags: { source: "match-report-lp-change", matchId },
    });
    if (error instanceof UnreadableRankError) throw error;
    return new Map();
  }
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
  const captured = input.captured ?? (await captureRanks(input, prismaClient));
  const previous = await previousRanks(input, prismaClient);
  return new Map(
    [...captured].map(([puuid, { after }]) => [
      puuid,
      { before: previous.get(puuid) ?? undefined, after },
    ]),
  );
}
