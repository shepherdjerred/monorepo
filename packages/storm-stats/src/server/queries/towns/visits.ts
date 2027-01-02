/**
 * Weekly visitors to towns. The game counts different non-members and sends a
 * number only for a town with enough of them, so a finished week with no number
 * means few came, and the site never says who.
 */
import type { Database } from "bun:sqlite";
import type {
  Settlement,
  TownDetail,
  TownsResponse,
} from "@shepherdjerred/storm-stats/shared/next/towns.ts";
import {
  addCalendarDays,
  mondayOfCalendarDay,
  toPacificDay,
} from "@shepherdjerred/storm-stats/server/time.ts";

const WEEKS_SHOWN = 8;
const TOWNS_RANKED = 5;

/**
 * The weeks counted from start to end, newest first: the week counting began
 * is left out, as is any the game hasn't reported yet.
 */
function countedWeeks(db: Database): string[] {
  const coverage = db
    .query<{ tracked_since: string; updated_at: string }, []>(
      `SELECT tracked_since, updated_at FROM stats_collection_coverage
       WHERE stream = 'town_visits'`,
    )
    .get();
  if (coverage === null) return [];
  const first = addCalendarDays(
    mondayOfCalendarDay(toPacificDay(coverage.tracked_since)),
    7,
  );
  const weeks: string[] = [];
  let week = addCalendarDays(
    mondayOfCalendarDay(toPacificDay(coverage.updated_at)),
    -7,
  );
  while (week >= first && weeks.length < WEEKS_SHOWN) {
    weeks.push(week);
    week = addCalendarDays(week, -7);
  }
  return weeks;
}

export function loadTownVisits(
  db: Database,
  { name, kind, founded }: Settlement,
): TownDetail["visits"] {
  if (kind !== "town") return null;
  // A town the game hasn't described can't be told apart from a quiet one.
  const known = db
    .query<{ townId: string }, [string]>(
      `SELECT town_id AS townId FROM town_details
       WHERE kind = 'town' AND name = ?`,
    )
    .get(name);
  if (known === null) return null;
  const counts = new Map(
    db
      .query<{ week: string; visitors: number }, [string]>(
        `SELECT week_start AS week, visitors FROM town_visits
         WHERE town_id = ?`,
      )
      .all(known.townId)
      .map(({ week, visitors }) => [week, visitors]),
  );
  const firstWeek = founded === null ? "" : mondayOfCalendarDay(founded);
  const weeks = countedWeeks(db)
    .filter((week) => week >= firstWeek)
    .map((week) => ({ weekStart: week, visitors: counts.get(week) ?? null }));
  return weeks.length === 0 ? null : weeks;
}

/** Only towns the site shows, and only those with a number. */
export function loadMostVisited(
  db: Database,
  shown: readonly Settlement[],
  now: Date,
): TownsResponse["mostVisited"] {
  const [weekStart] = countedWeeks(db);
  if (weekStart === undefined) return null;
  const names = new Set(
    shown.filter(({ kind }) => kind === "town").map(({ name }) => name),
  );
  const towns = db
    .query<{ name: string; visitors: number }, [string]>(
      `SELECT town_details.name AS name, town_visits.visitors AS visitors
       FROM town_visits
       JOIN town_details USING (town_id)
       WHERE town_visits.week_start = ? AND town_details.kind = 'town'`,
    )
    .all(weekStart)
    .filter(({ name }) => names.has(name))
    // A tie goes to the name, as on Leaderboards.
    .toSorted((a, b) => b.visitors - a.visitors || a.name.localeCompare(b.name))
    .slice(0, TOWNS_RANKED);
  if (towns.length === 0) return null;
  const lastWeek = addCalendarDays(mondayOfCalendarDay(toPacificDay(now)), -7);
  return { weekStart, isLastWeek: weekStart === lastWeek, towns };
}
