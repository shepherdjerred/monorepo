import {
  ExploreQuerySchema,
  type ExploreQuery,
} from "@shepherdjerred/storm-stats/shared/explore.ts";
import { SERVER_EXPLORE_API_PATH } from "@shepherdjerred/storm-stats/shared/next/server-explore.ts";
import { RECORDS_BEGAN_DAY } from "@shepherdjerred/storm-stats/server/next/rules/records-began.ts";
import { periods } from "@shepherdjerred/storm-stats/server/explore/explore-activity.ts";
import { loadServerExplore } from "@shepherdjerred/storm-stats/server/next/server-explore.ts";
import {
  addCalendarDays,
  mondayOfCalendarDay,
  toPacificDay,
} from "@shepherdjerred/storm-stats/server/time.ts";
import type { NextRead, NextReadRequest, NextReadResult } from "./read.ts";

const bad = (error: string): NextReadResult => ({ status: 400, error });

/**
 * Presets end yesterday, as every date range here does, and start no earlier
 * than the records, so a total never counts days the charts leave out. The old
 * "last 7, 30 and 90 days" included today; their links now mean full days.
 */
function fullDays(filters: ExploreQuery, today: string): ExploreQuery {
  if (filters.from !== undefined) return filters;
  // With no range, the explore report would count seven days up to today.
  const range = filters.range ?? "7d";
  if (range !== "7d" && range !== "30d" && range !== "90d") return filters;
  const days = { "7d": 7, "30d": 30, "90d": 90 } as const;
  const from = addCalendarDays(today, -days[range]);
  const to = addCalendarDays(today, -1);
  return {
    ...filters,
    range: undefined,
    from:
      from < RECORDS_BEGAN_DAY && to >= RECORDS_BEGAN_DAY
        ? RECORDS_BEGAN_DAY
        : from,
    to,
  };
}

function readExplore({ db, query, now }: NextReadRequest): NextReadResult {
  if ([...query.keys()].length !== new Set(query.keys()).size)
    return bad("Use each filter only once.");
  const parsed = ExploreQuerySchema.safeParse(Object.fromEntries(query));
  if (!parsed.success) return bad("Check the dates and filters.");
  // Whether someone has left Spawn says where they've been, and choosing that
  // group would list them by name.
  if (parsed.data.milestone === "spawn")
    return bad("Choose a different first step.");
  const today = toPacificDay(now);
  const filters = fullDays(parsed.data, today);
  const { from, to } = periods(filters, today);
  if (to > today) return bad("End the range on or before today.");
  if (filters.day !== undefined && (filters.day < from || filters.day > to))
    return bad("Choose a day in the selected range.");
  if (
    filters.cohort !== undefined &&
    (mondayOfCalendarDay(filters.cohort) !== filters.cohort ||
      filters.cohort < mondayOfCalendarDay(from) ||
      filters.cohort > to)
  )
    return bad("Choose a join week in this range.");
  return { status: 200, body: loadServerExplore(db, filters, now) };
}

export const serverReads: readonly NextRead[] = [
  { path: SERVER_EXPLORE_API_PATH, read: readExplore },
];
