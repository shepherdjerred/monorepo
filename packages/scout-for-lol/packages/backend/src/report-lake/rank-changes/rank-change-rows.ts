import {
  ladderPointsChange,
  RankSchema,
  type DuckDbColumnType,
  type LeaguePuuid,
  type Rank,
  type RiotMatchId,
} from "@scout-for-lol/data";
import { z } from "zod";

/**
 * `rank_changes`: how much LP an account gained or lost with each ranked game,
 * one row per game whose change is known.
 *
 * The LP a row states runs from the account's previous recorded rank in that
 * queue, so it also holds any games Scout did not see and any rank decay in
 * between. Added up over a period it is the last rank minus the one before the
 * period began. A game with no known change has no row: the account was
 * unranked, it is the first recorded rank, its own rank was recorded too late
 * to be known, or Riot may have reset ranks since the game before.
 */
export const RANK_CHANGE_LAKE_COLUMNS = {
  match_id: "VARCHAR",
  puuid: "VARCHAR",
  queue: "VARCHAR",
  lp_change: "INTEGER",
} as const satisfies Record<string, DuckDbColumnType>;

export type RankChangeLakeRow = {
  match_id: RiotMatchId;
  puuid: LeaguePuuid;
  queue: string;
  lp_change: number;
};

/** The `MatchRankHistory` columns a change is derived from. */
export type RankHistoryRecord = {
  id: number;
  matchId: RiotMatchId;
  puuid: LeaguePuuid;
  queueType: string;
  rankAfter: string | null;
  matchGameEndAt: Date | null;
  capturedAt: Date;
};

const StoredRankSchema = z
  .string()
  .transform((text): unknown => JSON.parse(text))
  .pipe(RankSchema);

type RankedGame = { record: RankHistoryRecord; rank: Rank; playedAt: Date };

/** A stored rank nobody can read: a broken writer, so nothing works around it. */
export class UnreadableRankError extends Error {
  override readonly name = "UnreadableRankError";
}

/** A rank nobody can read stops the build. */
function rankedGame(record: RankHistoryRecord): RankedGame[] {
  const { id, matchId, rankAfter, matchGameEndAt, capturedAt } = record;
  if (rankAfter === null || rankAfter.length === 0) return [];
  try {
    return [
      {
        record,
        rank: StoredRankSchema.parse(rankAfter),
        // The oldest records have no game end, only when they were captured.
        playedAt: matchGameEndAt ?? capturedAt,
      },
    ];
  } catch (error) {
    throw new UnreadableRankError(
      `MatchRankHistory record ${id.toString()} (match ${matchId}) has an unreadable rankAfter. To repair it, correct that value or set it to NULL, which counts its LP with the player's next game.`,
      { cause: error },
    );
  }
}

/** A game's LP change and the rank it is measured from. */
export type RankChange = {
  record: RankHistoryRecord;
  previousRank: Rank;
  lpChange: number;
};

/**
 * One account's changes, from all of its records.
 *
 * The previous rank is the last known one in game order. The stored
 * `rankBefore` is not used, because it is fixed when a record is inserted
 * (AI-2826): a game recorded after a later one overlaps it, and adding both up
 * would count the same LP twice.
 *
 * Two kinds of record are passed over, and their LP lands on the next game.
 * One has no rank: a failed Riot lookup is stored exactly like an unranked
 * player. The other was captured once a later game had ended, so the rank it
 * holds is from after that game too. That one is kept when the later game has
 * no known rank: nothing else states that game's LP, so none is counted twice.
 *
 * Games are put in order by when they ended, but a reset is judged by when each
 * rank was captured: a game that ended before a reset can hold a rank from
 * after it.
 */
export function rankChanges(
  records: readonly RankHistoryRecord[],
): RankChange[] {
  const inOrder = records
    .flatMap((record) => rankedGame(record))
    .toSorted(
      (left, right) =>
        left.playedAt.getTime() - right.playedAt.getTime() ||
        left.record.id - right.record.id,
    );
  const changes: RankChange[] = [];
  for (const ladder of Map.groupBy(
    inOrder,
    (game) => game.record.queueType,
  ).values()) {
    const ownRank = ladder.filter((game, index) => {
      const later = ladder[index + 1];
      return later === undefined || game.record.capturedAt < later.playedAt;
    });
    for (const [index, { record, rank }] of ownRank.entries()) {
      const previous = ownRank[index - 1];
      if (previous === undefined) continue;
      const lpChange = ladderPointsChange(
        { rank: previous.rank, at: previous.record.capturedAt },
        { rank, at: record.capturedAt },
      );
      if (lpChange === null) continue;
      changes.push({ record, previousRank: previous.rank, lpChange });
    }
  }
  return changes;
}

/** {@link rankChanges} as the lake stores them. */
export function rankChangeRows(
  records: readonly RankHistoryRecord[],
): RankChangeLakeRow[] {
  return rankChanges(records).map(({ record, lpChange }) => ({
    match_id: record.matchId,
    puuid: record.puuid,
    queue: record.queueType,
    lp_change: lpChange,
  }));
}
