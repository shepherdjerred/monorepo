import { z } from "zod";
import { REPORT_MAX_ROWS_LIMIT } from "#src/model/reports/report.ts";
import { quoteScoutQlString } from "#src/model/scoutql/editor/format-expr.ts";
import type { ScoutQlPreset } from "#src/model/scoutql/editor/presets.ts";

/**
 * "My week": one person's wins, LP and best champion, as an ordinary ScoutQL
 * preset. It is built for a person rather than listed with the others because
 * a server's report has no reader to mean by "my".
 */

/**
 * Who the week belongs to, as the full Riot ID of any one of their accounts.
 *
 * `player('…')` covers every account of the person it names. A Riot ID keeps
 * naming them after a rename, because the lake keeps each name an account has
 * played under. A Scout alias does not: once an admin changes it, the old one
 * names nobody. When a name stops meaning one followed person, the report
 * fails and says so.
 */
export const MyWeekPersonSchema = z
  .string()
  .trim()
  .regex(/^[^#]+#[^#]+$/u, "Use a full Riot ID, such as Name#TAG.");

export function myWeekPreset(riotId: string): ScoutQlPreset {
  const person = quoteScoutQlString(MyWeekPersonSchema.parse(riotId));
  return {
    id: "my-week",
    category: "Overview",
    title: "My week",
    description: "Wins, LP and best champion",
    query: `SELECT SUM(win::INT) AS wins, COUNT(*) AS games, SUM(lp_change) FILTER (WHERE queue = 'solo') AS lp_gained
FROM match_participants
WHERE player(${person})
  AND game_creation_at >= CURRENT_TIMESTAMP - INTERVAL 7 DAY
GROUP BY champion
ORDER BY wins DESC, games ASC
LIMIT ${REPORT_MAX_ROWS_LIMIT.toString()}
RENDER leaderboard`,
  };
}

type MyWeekRow = {
  label: string;
  values: readonly {
    column: string;
    value: string | number | boolean | null;
  }[];
};

export type MyWeekSummary = {
  wins: number;
  games: number;
  /** `null` when no game has a known LP change, which is not 0 LP. */
  lpGained: number | null;
  /** The champion with the most wins; `null` without a win. */
  bestChampion: string | null;
};

const CountSchema = z.number().int();

function valueOf(row: MyWeekRow, column: string) {
  const cell = row.values.find((value) => value.column === column);
  if (cell === undefined) {
    throw new Error(`A My week row has no "${column}" value.`);
  }
  return cell.value;
}

/**
 * The week's totals, from the preset's one row per champion.
 *
 * `null` when the report is as long as a report can be: rows may have been cut
 * off, and adding up the rest would state a total that is too low.
 */
export function summarizeMyWeek(
  rows: readonly MyWeekRow[],
): MyWeekSummary | null {
  if (rows.length >= REPORT_MAX_ROWS_LIMIT) return null;
  const sum = (column: string) =>
    rows.reduce(
      (total, row) => total + CountSchema.parse(valueOf(row, column)),
      0,
    );
  const changes = rows.flatMap((row) => {
    const change = CountSchema.nullable().parse(valueOf(row, "lp_gained"));
    return change === null ? [] : [change];
  });
  const best = rows[0];
  return {
    wins: sum("wins"),
    games: sum("games"),
    lpGained:
      changes.length === 0
        ? null
        : changes.reduce((total, change) => total + change, 0),
    bestChampion:
      best === undefined || CountSchema.parse(valueOf(best, "wins")) === 0
        ? null
        : best.label,
  };
}
