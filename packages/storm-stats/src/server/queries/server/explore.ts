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
import { listPlayers } from "@shepherdjerred/storm-stats/server/explore/explore-activity.ts";
import {
  community,
  joinSources,
} from "@shepherdjerred/storm-stats/server/explore/explore-community.ts";
import { engagement } from "@shepherdjerred/storm-stats/server/explore/explore-engagement.ts";
import { matchesReturn } from "@shepherdjerred/storm-stats/server/explore/explore-retention.ts";
import {
  countedPlayers,
  topPlayers,
} from "@shepherdjerred/storm-stats/server/next/rules/rankings.ts";
import { RECORDS_BEGAN_DAY } from "@shepherdjerred/storm-stats/server/next/rules/records-began.ts";
import {
  MIN_PEOPLE_FOR_PLACES,
  shownPlaces,
} from "@shepherdjerred/storm-stats/shared/next/shown-places.ts";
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

type PlaceRow = {
  uuid: string;
  world: string;
  mode: string;
  active: number;
};

/**
 * Everyone's active time over the chosen dates. No filter or chosen day narrows
 * this: a narrow one could leave a single named player.
 */
function placeRows(
  db: Database,
  { from, to }: { readonly from: string; readonly to: string },
): PlaceRow[] {
  const found = db
    .query<PlaceRow, [string, string]>(
      `SELECT player_uuid AS uuid, world, mode, SUM(active_ms) AS active
       FROM session_intervals WHERE pacific_day BETWEEN ? AND ?
       GROUP BY player_uuid, world, mode`,
    )
    .all(from, to);
  return countedPlayers(found).filter((row) => row.active > 0);
}

/** The places shown by the rule Worlds follows too, in hours. */
function placeHours<Key extends string>(
  rows: readonly PlaceRow[],
  key: (row: PlaceRow) => Key,
): { key: Key; hours: number }[] {
  return shownPlaces(rows, key).map(({ key: name, active }) => ({
    key: name,
    hours: msToHours(active),
  }));
}

/** Active hours by world and by game mode. */
function playtime(
  rows: readonly PlaceRow[],
): ServerExploreResponse["playtime"] {
  const world = (row: PlaceRow) => WorldBucketSchema.parse(row.world);
  const mode = (row: PlaceRow) => GameModeSchema.parse(row.mode);
  const worlds = placeHours(rows, world);
  const modes = placeHours(rows, mode);
  // A mode is mostly one set of worlds, so it could give away a world that was
  // left out. Modes are sent only when nothing at all is left out.
  const whole =
    worlds.length === new Set(rows.map((row) => world(row))).size &&
    modes.length === new Set(rows.map((row) => mode(row))).size;
  return {
    worlds: worlds.map(({ key, hours }) => ({ world: key, hours })),
    modes: whole ? modes.map(({ key, hours }) => ({ mode: key, hours })) : [],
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
  const places = placeRows(db, range);
  const enoughPlayed =
    new Set(places.map((row) => row.uuid)).size >= MIN_PEOPLE_FOR_PLACES;
  // Feature use says where people went too. Only Community shows it, and that
  // report refuses every filter.
  const features =
    social && enoughPlayed
      ? report.features
      : { ...report.features, actions: [] };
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
    // Leaving Spawn is where people went, often one or two of them.
    comparisons: report.comparisons.filter(
      ({ milestone }) => milestone !== "spawn",
    ),
    features,
    community: social ? community(db, buckets.current.keys(), range, at) : null,
    joins: social ? joinTotals(joinSources(db, range.from, range.to)) : null,
    playtime: playtime(places),
    players: social ? { total: 0, rows: [] } : playerList(db, query, periods),
  };
}
