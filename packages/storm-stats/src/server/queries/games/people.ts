import type { Database } from "bun:sqlite";
import { loadSkinHashLookup } from "@shepherdjerred/storm-stats/server/queries/skin-hashes.ts";
import { countedPlayers } from "@shepherdjerred/storm-stats/server/next/rules/rankings.ts";
import { sinceStatsStart } from "@shepherdjerred/storm-stats/server/next/rules/since-2026.ts";
import { knownPlayerName } from "@shepherdjerred/storm-stats/shared/player-name.ts";
import type { GamePlayer } from "@shepherdjerred/storm-stats/shared/next/games.ts";

/** One person's line on one saved scoreboard. */
export type ScoreLine = {
  readonly uuid: string;
  /** Empty when no real name is known, which keeps them out of rankings. */
  readonly name: string;
  readonly match_id: string;
  readonly map_id: string;
  readonly ended_at: string;
  readonly kit: string | null;
  readonly outcome: string;
  readonly kills: number;
  readonly assists: number;
  readonly damage_dealt: number;
  readonly damage_taken: number;
  readonly arms: number;
  readonly ability_uses: number;
  readonly shots_fired: number;
  readonly shots_hit: number;
  readonly time_alive_ms: number;
};

/**
 * Every person's scoreboard lines since 2026, newest match first. Bots (no id,
 * or an NPC's) and excluded accounts are left out; unnamed people stay for
 * totals.
 */
export function loadScoreLines(db: Database): ScoreLine[] {
  const rows = db
    .query<
      Omit<ScoreLine, "name"> & {
        readonly rowName: string;
        readonly knownName: string | null;
      },
      []
    >(
      `SELECT mp.player_uuid AS uuid, mp.player_name AS rowName,
              p.name AS knownName, m.match_id, m.map_id, m.ended_at, mp.kit,
              mp.outcome, mp.kills, mp.assists, mp.damage_dealt,
              mp.damage_taken, mp.arms, mp.ability_uses, mp.shots_fired,
              mp.shots_hit, mp.time_alive_ms
       FROM rwf_match_players mp
       JOIN rwf_matches m ON m.match_id = mp.match_id
       LEFT JOIN players p ON p.uuid = mp.player_uuid
       WHERE mp.player_uuid IS NOT NULL AND ${sinceStatsStart("m.ended_at")}
       ORDER BY m.ended_at DESC, m.match_id, mp.kills DESC, mp.id`,
    )
    .all();
  return countedPlayers(
    rows.map(({ rowName, knownName, ...line }) => ({
      ...line,
      name:
        knownPlayerName(knownName, line.uuid) ??
        knownPlayerName(rowName, line.uuid) ??
        "",
    })),
  );
}

export type ToPlayer = (row: {
  readonly uuid: string;
  readonly name: string;
}) => GamePlayer;

export function playerView(db: Database): ToPlayer {
  const skinHashOf = loadSkinHashLookup(db);
  return ({ uuid, name }) => ({ uuid, name, skinHash: skinHashOf(uuid) });
}

/** Groups rows under a key, keeping their order. */
export function groupRows<Row>(
  rows: readonly Row[],
  key: (row: Row) => string,
): Map<string, Row[]> {
  return Map.groupBy(rows, key);
}

export function sum<Row>(
  rows: readonly Row[],
  value: (row: Row) => number,
): number {
  return rows.reduce((total, row) => total + value(row), 0);
}

export function ratio(part: number, whole: number): number {
  return whole === 0 ? 0 : part / whole;
}

/** Each person's total of `value` over some lines, the highest first. */
export function totalsByPlayer(
  lines: readonly ScoreLine[],
  value: (line: ScoreLine) => number,
): { readonly uuid: string; readonly name: string; readonly value: number }[] {
  return [...Map.groupBy(lines, (line) => line.uuid).entries()]
    .map(([uuid, own]) => ({
      uuid,
      name: own[0]?.name ?? "",
      value: sum(own, value),
    }))
    .toSorted((a, b) => b.value - a.value || a.name.localeCompare(b.name));
}
