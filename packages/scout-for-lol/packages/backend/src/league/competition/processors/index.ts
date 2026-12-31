import type {
  HighestRankCriteria,
  MostRankClimbCriteria,
  Ranks,
} from "@scout-for-lol/data";
import { match } from "ts-pattern";
import { processHighestRank } from "#src/league/competition/processors/highest-rank.ts";
import { processMostRankClimb } from "#src/league/competition/processors/most-rank-climb.ts";
import type {
  LeaderboardEntry,
  PlayerWithAccounts,
  RanksAt,
} from "#src/league/competition/processors/types.ts";

/**
 * Snapshot data that may be needed for rank-based criteria
 */
export type SnapshotData = {
  startSnapshots: Record<number, RanksAt>;
  endSnapshots: Record<number, RanksAt>;
  currentRanks: Record<number, Ranks>;
};

export type RankCompetitionCriteria =
  | HighestRankCriteria
  | MostRankClimbCriteria;

/**
 * Dispatcher for rank-based competition criteria (`HIGHEST_RANK` and `MOST_RANK_CLIMB`).
 * Match-based criteria are evaluated directly via ScoutQL/DuckDB in `leaderboard-match.ts`.
 */
export function processRankCriteria(
  criteria: RankCompetitionCriteria,
  participants: PlayerWithAccounts[],
  snapshotData: SnapshotData,
): LeaderboardEntry[] {
  return match(criteria)
    .with({ type: "HIGHEST_RANK" }, (c) =>
      processHighestRank(participants, c, snapshotData.currentRanks),
    )
    .with({ type: "MOST_RANK_CLIMB" }, (c) =>
      processMostRankClimb(
        participants,
        c,
        snapshotData.startSnapshots,
        snapshotData.endSnapshots,
      ),
    )
    .exhaustive();
}
