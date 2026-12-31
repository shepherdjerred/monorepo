import type { Database } from "bun:sqlite";
import {
  EXPLORE_PAGE_SIZE,
  type ExploreQuery,
  type ExploreResponse,
} from "@shepherdjerred/storm-stats/shared/explore.ts";
import type { ServerExploreResponse } from "@shepherdjerred/storm-stats/shared/next/server-explore.ts";
import {
  GameModeSchema,
  WorldBucketSchema,
} from "@shepherdjerred/storm-stats/shared/contract.ts";
import { activityPeriods } from "@shepherdjerred/storm-stats/server/explore/activity-summary.ts";
import { queryExplore } from "@shepherdjerred/storm-stats/server/explore/explore.ts";
import {
  listPlayers,
  type ExplorerPlayer,
} from "@shepherdjerred/storm-stats/server/explore/explore-activity.ts";
import {
  community,
  joinSources,
} from "@shepherdjerred/storm-stats/server/explore/explore-community.ts";
import { engagement } from "@shepherdjerred/storm-stats/server/explore/explore-engagement.ts";
import { matchesReturn } from "@shepherdjerred/storm-stats/server/explore/explore-retention.ts";
import { topPlayers } from "@shepherdjerred/storm-stats/server/next/rules/rankings.ts";
import { RECORDS_BEGAN_DAY } from "@shepherdjerred/storm-stats/server/next/rules/records-began.ts";
import { msToHours } from "@shepherdjerred/storm-stats/server/time.ts";

type Periods = ReturnType<typeof activityPeriods>;

/** Who is behind the chosen number, day or return window. */
function includes(
  query: ExploreQuery,
  periods: Periods,
): Parameters<typeof listPlayers>[1] {
  const from = query.day ?? periods.range.from;
  return (player, totals) => {
    if (query.section === "retention")
      return (
        player.firstDay >= periods.range.from &&
        matchesReturn(player, query, periods.limits)
      );
    switch (query.metric) {
      case "newPlayers":
        return player.firstDay >= from;
      case "returningPlayers":
        return player.firstDay < from;
      case "activeHours":
        return totals.active > 0;
      case "connectedHours":
        return totals.connected > 0;
      case "sessions":
        return totals.sessions.size > 0;
      case "players":
        return true;
    }
  };
}

/** Named people who have played since records began, a page at a time. */
function playerList(
  db: Database,
  query: ExploreQuery,
  periods: Periods,
): ServerExploreResponse["players"] {
  const bucket =
    query.day === undefined
      ? periods.buckets.current
      : periods.buckets.days.get(query.day);
  if (bucket === undefined) return { total: 0, rows: [] };
  const all = listPlayers(bucket, includes(query, periods), query.sort);
  const listed = topPlayers(db, all, all.length);
  const offset = (query.page - 1) * EXPLORE_PAGE_SIZE;
  return {
    total: listed.length,
    rows: listed.slice(offset, offset + EXPLORE_PAGE_SIZE),
  };
}

/** Active hours by world and by game mode over the chosen days. */
function playtime(
  db: Database,
  players: Iterable<ExplorerPlayer>,
  { from, to }: { readonly from: string; readonly to: string },
): ServerExploreResponse["playtime"] {
  const chosen = new Set([...players].map((player) => player.uuid));
  const rows = db
    .query<
      { player_uuid: string; world: string; mode: string; active: number },
      [string, string]
    >(
      `SELECT player_uuid, world, mode, SUM(active_ms) AS active
       FROM session_intervals WHERE pacific_day BETWEEN ? AND ?
       GROUP BY player_uuid, world, mode`,
    )
    .all(from, to)
    .filter((row) => chosen.has(row.player_uuid));
  const sum = <Key extends string>(
    key: (row: (typeof rows)[number]) => Key,
  ) => {
    const totals = new Map<Key, number>();
    for (const row of rows)
      totals.set(key(row), (totals.get(key(row)) ?? 0) + row.active);
    return [...totals].filter(([, ms]) => ms > 0).sort(([, a], [, b]) => b - a);
  };
  return {
    worlds: sum((row) => WorldBucketSchema.parse(row.world)).map(
      ([world, ms]) => ({ world, hours: msToHours(ms) }),
    ),
    modes: sum((row) => GameModeSchema.parse(row.mode)).map(([mode, ms]) => ({
      mode,
      hours: msToHours(ms),
    })),
  };
}

function joinTotals(
  sources: NonNullable<ExploreResponse["acquisition"]>["sources"],
): NonNullable<ServerExploreResponse["joins"]> {
  return {
    sessions: sources.reduce((total, row) => total + row.sessions, 0),
    firstJoins: sources.reduce((total, row) => total + row.firstJoins, 0),
  };
}

export function loadServerExplore(
  db: Database,
  query: ExploreQuery,
  now: Date,
): ServerExploreResponse {
  const at = now.toISOString();
  const periods = activityPeriods(db, query, at);
  const { range, limits, buckets } = periods;
  const tracked = limits.trackedFrom ?? RECORDS_BEGAN_DAY;
  const recordsSince =
    tracked > RECORDS_BEGAN_DAY ? tracked : RECORDS_BEGAN_DAY;
  // A period before the records holds fewer days than it names.
  const comparable = range.previousFrom >= recordsSince;
  const report = queryExplore(db, query, at);
  const social = query.section === "community";
  return {
    today: limits.today,
    recordsSince,
    current: periods.current,
    previous: comparable ? periods.previous : null,
    days: periods.days
      .filter((pair) => pair.current.from >= recordsSince)
      .map((pair) => ({
        current: pair.current,
        previous: comparable ? pair.previous : null,
      })),
    engagement: engagement(db, buckets, range, limits),
    cohorts: report.cohorts,
    rates: report.rates,
    previousRates: comparable ? report.previousRates : null,
    comparisons: report.comparisons,
    features: report.features,
    community: social ? community(db, buckets.current.keys(), range, at) : null,
    joins: social ? joinTotals(joinSources(db, range.from, range.to)) : null,
    playtime: playtime(db, buckets.current.keys(), range),
    players: social ? { total: 0, rows: [] } : playerList(db, query, periods),
  };
}
