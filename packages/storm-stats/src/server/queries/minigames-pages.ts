import type { Database } from "bun:sqlite";
import { competitionRanks } from "@shepherdjerred/storm-stats/shared/leaderboard.ts";
import type { MinigamesOverviewResponse } from "@shepherdjerred/storm-stats/shared/domain-contracts.ts";
import {
  BOARD_SIZE,
  type Board,
  type LeaderboardPage,
  type MinigamesQuery,
} from "@shepherdjerred/storm-stats/shared/minigames.ts";
import type { PlayerGameplayRow } from "@shepherdjerred/storm-stats/server/schema.ts";
import type { PlayerRwfDetailRow } from "@shepherdjerred/storm-stats/server/schema-domains.ts";
import {
  computeKdr,
  safePercent,
} from "@shepherdjerred/storm-stats/server/time.ts";
import type { SkinHashLookup } from "./skin-hashes.ts";

type Entry = { name: string; uuid: string };

function sortValue(row: Entry, key: string) {
  if (key === "arms" && "arms" in row && "defuses" in row)
    return Number(row.arms) + Number(row.defuses);
  const field: unknown = Object.getOwnPropertyDescriptor(row, key)?.value;
  if (typeof field === "number" || typeof field === "string") return field;
  return null;
}

// Rank a selected numeric metric within each arena even on an unfiltered
// board. Text sorts preserve the official career metric.
export function pageLeaderboard<T extends Entry>(
  rows: T[],
  board: Board,
  query: MinigamesQuery,
  options: { score: (row: T) => number; group?: (row: T) => string },
) {
  const active = (query.board ?? "rwf") === board ? query : {};
  const { score, group } = options;
  const groups =
    group === undefined
      ? []
      : [...new Set(rows.map((row) => group(row)))].sort();
  const ranked =
    group === undefined || active.group === undefined
      ? rows
      : rows.filter((row) => group(row) === active.group);
  const search = active.player?.toLowerCase();
  const entries = ranked.map((row) => ({
    row,
    sort: active.order === undefined ? null : sortValue(row, active.order),
    group: group?.(row) ?? "",
  }));
  const ranks = competitionRanks(
    entries,
    ({ row, sort }) => (typeof sort === "number" ? sort : score(row)),
    (entry) => entry.group,
  );
  const hits = entries.filter(
    ({ row }) =>
      search === undefined ||
      row.uuid === search ||
      row.name.toLowerCase().includes(search),
  );
  const factor = active.direction === "ascending" ? 1 : -1;
  hits.sort((a, b) => {
    if (a.group !== b.group) return a.group.localeCompare(b.group);
    if (typeof a.sort === "string" && typeof b.sort === "string")
      return factor * a.sort.localeCompare(b.sort);
    if (typeof a.sort === "number" && typeof b.sort === "number")
      return factor * (a.sort - b.sort);
    return 0;
  });
  const offset = ((active.page ?? 1) - 1) * BOARD_SIZE;
  const selected = hits.slice(offset, offset + BOARD_SIZE);
  const meta: LeaderboardPage = {
    groups,
    ranks: selected.map((hit) => {
      const rank = ranks.get(hit);
      if (rank === undefined)
        throw new Error("Missing rank for a measured leaderboard score");
      return rank;
    }),
    total: hits.length,
  };
  return { rows: selected.map((hit) => hit.row), meta };
}

export function queryRwfRecentMatches(
  db: Database,
  page: number,
): MinigamesOverviewResponse["rwfRecentMatches"] {
  const matchRows = db
    .query<
      {
        match_id: string;
        map_id: string;
        started_at: string;
        ended_at: string;
        duration_ms: number;
        winner_team: string | null;
        end_reason: string;
        humans_count: number;
        bots_count: number;
      },
      [number, number]
    >(
      `SELECT match_id, map_id, started_at, ended_at, duration_ms,
              winner_team, end_reason, humans_count, bots_count
       FROM rwf_matches
       ORDER BY ended_at DESC,match_id
       LIMIT ? OFFSET ?`,
    )
    .all(BOARD_SIZE, (page - 1) * BOARD_SIZE);

  const mvpStmt = db.query<{ player_name: string; kills: number }, [string]>(
    `SELECT player_name, kills
     FROM rwf_match_players
     WHERE match_id = ?
     ORDER BY kills DESC, damage_dealt DESC, player_name ASC
     LIMIT 1`,
  );

  return matchRows.map((m) => {
    const mvp = mvpStmt.get(m.match_id);
    return {
      matchId: m.match_id,
      mapId: m.map_id,
      startedAt: m.started_at,
      endedAt: m.ended_at,
      durationMs: m.duration_ms,
      winnerTeam: m.winner_team,
      endReason: m.end_reason,
      humansCount: m.humans_count,
      botsCount: m.bots_count,
      mvpName: mvp?.player_name ?? null,
      mvpKills: mvp?.kills ?? 0,
    };
  });
}

const ZERO_RWF_DETAIL: Omit<PlayerRwfDetailRow, "player_uuid" | "captured_at"> =
  {
    assists: 0,
    suicides: 0,
    win_streak: 0,
    best_win_streak: 0,
    best_killstreak: 0,
    time_ms: 0,
    steaks: 0,
    arms: 0,
    defuses: 0,
    explosions: 0,
    damage_dealt: 0,
    shots_fired: 0,
    shots_hit: 0,
    kits_owned: 0,
  };

export function toRwfLeaderRow(
  g: PlayerGameplayRow,
  detail: PlayerRwfDetailRow | undefined,
  skinHashOf: SkinHashLookup,
): MinigamesOverviewResponse["rwfLeaders"][number] {
  const d = detail ?? ZERO_RWF_DETAIL;
  return {
    uuid: g.player_uuid,
    name: g.player_name,
    skinHash: skinHashOf(g.player_uuid),
    matches: g.rwf_matches,
    wins: g.rwf_wins,
    losses: g.rwf_losses,
    winRate: safePercent(g.rwf_wins, g.rwf_matches),
    kills: g.rwf_kills,
    assists: d.assists,
    deaths: g.rwf_deaths,
    kdr: computeKdr(g.rwf_kills, g.rwf_deaths),
    winStreak: d.win_streak,
    bestWinStreak: d.best_win_streak,
    bestKillstreak: d.best_killstreak,
    arms: d.arms,
    defuses: d.defuses,
    explosions: d.explosions,
    damageDealt: d.damage_dealt,
    accuracyPercent: safePercent(d.shots_hit, d.shots_fired),
    kitsOwned: d.kits_owned,
  };
}

/** The only arena with waves; the others report the survival round reached. */
const COLOSSEUM_ARENA_ID = "colosseum";

/** The deepest Colosseum wave, from finished runs and from players' own bests. */
export function highestColosseumWave(
  db: Database,
  leaders: readonly { readonly arena: string; readonly bestWave: number }[],
): number {
  const runs = db
    .query<{ wave: number | null }, []>(
      "SELECT MAX(waves_cleared) AS wave FROM arena_runs WHERE mode = 'classic'",
    )
    .get();
  return leaders
    .filter((row) => row.arena === COLOSSEUM_ARENA_ID)
    .reduce((best, row) => Math.max(best, row.bestWave), runs?.wave ?? 0);
}
