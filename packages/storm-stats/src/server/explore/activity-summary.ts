import type { Database } from "bun:sqlite";
import type {
  ExploreQuery,
  OverviewActivity,
} from "@shepherdjerred/storm-stats/shared/explore.ts";
import {
  addCalendarDays,
  buildCalendarDaySeries,
  mondayOfCalendarDay,
  toPacificDay,
} from "@shepherdjerred/storm-stats/server/time.ts";
import {
  buildBuckets,
  extent,
  periods,
  summarize,
} from "./explore-activity.ts";
import { groupCohorts } from "./explore-retention.ts";

export function activityPeriods(
  db: Database,
  query: ExploreQuery,
  now: string,
) {
  const limits = extent(db, toPacificDay(now));
  const range = periods(query, limits.today);
  const buckets = buildBuckets(db, query, now, range);
  const current = summarize(buckets.current, range.from, range.to, limits);
  const previous = summarize(
    buckets.previous,
    range.previousFrom,
    range.previousTo,
    limits,
  );
  const days = buildCalendarDaySeries(range.to, range.days).map((day) => {
    const prior = addCalendarDays(day, -range.days);
    return {
      current: summarize(buckets.days.get(day), day, day, limits),
      previous: summarize(buckets.days.get(prior), prior, prior, limits),
    };
  });
  return { limits, range, buckets, current, previous, days };
}

/** Four most recent join weeks as of the selected end date. */
export function overviewActivity(
  db: Database,
  query: ExploreQuery,
  now: string,
): OverviewActivity {
  const { current, previous, days, limits } = activityPeriods(db, query, now);
  const cohortFrom = addCalendarDays(mondayOfCalendarDay(current.to), -21);
  const joinWeeks = {
    ...query,
    range: undefined,
    from: cohortFrom,
    to: current.to,
  };
  const cohorts = buildBuckets(
    db,
    joinWeeks,
    now,
    periods(joinWeeks, limits.today),
  );
  return {
    current,
    previous,
    days,
    today: limits.today,
    cohortFrom,
    cohorts: groupCohorts(
      [...cohorts.current.keys()].filter(
        (player) =>
          player.firstDay >= cohortFrom && player.firstDay <= current.to,
      ),
      limits,
    ),
  };
}
