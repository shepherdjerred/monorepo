import type { Database } from "bun:sqlite";
import { queryRwfMatchDetail } from "@shepherdjerred/storm-stats/server/queries/rwf-match.ts";
import { isCitizensNpcUuid } from "@shepherdjerred/storm-stats/server/hygiene.ts";
import { topPlayers } from "@shepherdjerred/storm-stats/server/next/rules/rankings.ts";
import { sinceStatsStart } from "@shepherdjerred/storm-stats/server/next/rules/since-2026.ts";
import { knownPlayerName } from "@shepherdjerred/storm-stats/shared/player-name.ts";
import { BOARD_SIZE } from "@shepherdjerred/storm-stats/shared/minigames.ts";
import type { RwfMatchDetailResponse } from "@shepherdjerred/storm-stats/shared/domain-contracts.ts";
import type { MatchSummary } from "@shepherdjerred/storm-stats/shared/next/games.ts";
import {
  playerView,
  totalsByPlayer,
  type ScoreLine,
  type ToPlayer,
} from "./people.ts";

export type MatchRow = {
  readonly match_id: string;
  readonly map_id: string;
  readonly ended_at: string;
  readonly duration_ms: number;
  readonly winner_team: string | null;
  readonly end_reason: string;
  readonly humans_count: number;
  readonly bots_count: number;
};

/** Every saved match since 2026, newest first. */
export function loadMatches(db: Database): MatchRow[] {
  return db
    .query<MatchRow, []>(
      `SELECT match_id, map_id, ended_at, duration_ms, winner_team, end_reason,
              humans_count, bots_count
       FROM rwf_matches
       WHERE ${sinceStatsStart("ended_at")}
       ORDER BY ended_at DESC, match_id`,
    )
    .all();
}

/** The person with the most kills among some lines, if anyone made one. */
export function mostKills(
  lines: readonly ScoreLine[],
  toPlayer: ToPlayer,
): MatchSummary["mostKills"] {
  const [best] = topPlayers(
    totalsByPlayer(lines, (line) => line.kills),
    1,
  );
  return best === undefined || best.value === 0
    ? null
    : { player: toPlayer(best), kills: best.value };
}

export function matchSummaries(
  db: Database,
  matches: readonly MatchRow[],
  lines: readonly ScoreLine[],
): MatchSummary[] {
  const toPlayer = playerView(db);
  const byMatch = Map.groupBy(lines, (line) => line.match_id);
  return matches.map((match) => ({
    matchId: match.match_id,
    mapId: match.map_id,
    endedAt: match.ended_at,
    durationMs: match.duration_ms,
    winnerTeam: match.winner_team,
    endReason: match.end_reason,
    humans: match.humans_count,
    bots: match.bots_count,
    mostKills: mostKills(byMatch.get(match.match_id) ?? [], toPlayer),
  }));
}

export function queryMatchPage(
  db: Database,
  lines: readonly ScoreLine[],
  page: number,
): { total: number; page: number; matches: MatchSummary[] } {
  const matches = loadMatches(db);
  return {
    total: matches.length,
    page,
    matches: matchSummaries(
      db,
      matches.slice((page - 1) * BOARD_SIZE, page * BOARD_SIZE),
      lines,
    ),
  };
}

/**
 * One match's scoreboard since 2026. A person without a known name is left
 * out; the match's result is stored, so no score changes. An NPC is a bot.
 */
export function queryScoreboard(
  db: Database,
  matchId: string,
  nowIso: string,
): RwfMatchDetailResponse | null {
  const known = db
    .query<{ match_id: string }, [string]>(
      `SELECT match_id FROM rwf_matches
       WHERE match_id = ? AND ${sinceStatsStart("ended_at")}`,
    )
    .get(matchId);
  const detail =
    known === null ? null : queryRwfMatchDetail(db, matchId, nowIso);
  if (detail === null) return null;
  return {
    ...detail,
    players: detail.players
      .map((player) =>
        isCitizensNpcUuid(player.uuid)
          ? { ...player, uuid: null, skinHash: null }
          : player,
      )
      .filter(
        (player) =>
          player.uuid === null ||
          knownPlayerName(player.name, player.uuid) !== null,
      ),
  };
}
