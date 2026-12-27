import type { Database } from "bun:sqlite";
import { INGEST_CONTRACT } from "@shepherdjerred/storm-stats/shared/contract.ts";
import {
  EXPLORE_PAGE_SIZE,
  type ExploreQuery,
  type ExploreResponse,
} from "@shepherdjerred/storm-stats/shared/explore.ts";
import {
  addCalendarDays,
  toPacificDay,
} from "@shepherdjerred/storm-stats/server/time.ts";
import {
  coverage,
  listPlayers,
  type ExplorerPlayer,
} from "./explore-activity.ts";
import {
  compareMilestones,
  groupCohorts,
  matchesReturn,
  rates,
} from "./explore-retention.ts";
import { community, joinSources } from "./explore-community.ts";
import { activityPeriods } from "./activity-summary.ts";
import { engagement } from "./explore-engagement.ts";

// A date, platform or milestone can isolate one visitor. New actions must
// explicitly opt in here before they appear in any public table or export.
const PUBLIC_ACTIONS = new Set([
  "onboarding/guide_opened",
  "survival/home_set",
  "survival/home_used",
  "survival/warp_used",
  "survival/random_teleport",
  "shops/opened",
  "towns/viewed",
  "towns/created",
  "towns/joined",
  "towns/land_claimed",
  "quests/journal_opened",
  "quests/started",
  "quests/completed",
  "spells/cast",
  "arena/joined",
  "arena/match_started",
  "arena/match_completed",
  "arena/left",
  "search_and_destroy/joined",
  "search_and_destroy/match_started",
  "search_and_destroy/match_completed",
  "search_and_destroy/left",
  "seasonal/overview_opened",
  "seasonal/doors_opened",
  "seasonal/top_opened",
]);

type FeatureRow = {
  player_uuid: string;
  feature: string;
  action: string;
  occurred_at: string;
};

function adoption(
  db: Database,
  players: Map<string, ExplorerPlayer>,
  { from, to }: { from: string; to: string },
  today: string,
): ExploreResponse["features"] {
  const tracking = db
    .query<{ tracked_since: string; updated_at: string }, []>(
      "SELECT tracked_since, updated_at FROM stats_collection_coverage WHERE stream='features'",
    )
    .get();
  const since = tracking?.tracked_since ?? null;
  const through = tracking?.updated_at ?? null;
  const status = coverage(
    { from, to },
    {
      today,
      trackedFrom: since === null ? null : toPacificDay(since),
      observedThrough: through === null ? null : toPacificDay(through),
    },
  );
  if (status === "unavailable")
    return { coverage: status, since, through, actions: [] };
  const actions = INGEST_CONTRACT.featureActions
    .filter(({ feature, action }) => PUBLIC_ACTIONS.has(feature + "/" + action))
    .map(({ feature, action }) => ({
      feature,
      action,
      events: 0,
      people: new Map<string, Set<string>>(),
    }));
  const pairs = new Map(
    actions.map((row) => [row.feature + "/" + row.action, row]),
  );
  const rows = db
    .query<FeatureRow, [string, string]>(`
    SELECT player_uuid,feature,action,occurred_at FROM feature_events
    WHERE occurred_at >= ? AND occurred_at < ?`)
    .iterate(from, addCalendarDays(to, 2));
  for (const row of rows) {
    if (
      !players.has(row.player_uuid) ||
      !PUBLIC_ACTIONS.has(row.feature + "/" + row.action)
    )
      continue;
    const day = toPacificDay(row.occurred_at);
    if (day < from || day > to) continue;
    const pair = pairs.get(row.feature + "/" + row.action);
    if (!pair)
      throw new Error("Unrecognized feature event in the analytics store");
    pair.events++;
    const days = pair.people.get(row.player_uuid) ?? new Set<string>();
    days.add(day);
    pair.people.set(row.player_uuid, days);
  }
  return {
    coverage: status,
    since,
    through,
    actions: actions
      .map(({ feature, action, events, people }) => ({
        feature,
        action,
        events,
        users: people.size,
        repeatUsers: [...people.values()].filter((days) => days.size > 1)
          .length,
      }))
      .sort((a, b) => b.users - a.users || b.events - a.events),
  };
}

export function queryExplore(
  db: Database,
  q: ExploreQuery,
  now: string,
): ExploreResponse {
  const { limits, range, buckets, current, previous, days } = activityPeriods(
    db,
    q,
    now,
  );
  const { today } = limits;
  const newcomers = [...buckets.current.keys()].filter(
    (player) => player.firstDay >= range.from,
  );
  const priorNewcomers = [...buckets.previous.keys()].filter(
    (player) => player.firstDay >= range.previousFrom,
  );
  const bucket =
    q.day === undefined ? buckets.current : buckets.days.get(q.day);
  const aggregate = q.section === "community" || q.section === "acquisition";
  const rows =
    bucket && !aggregate
      ? listPlayers(
          bucket,
          (player, totals) => {
            if (q.section === "retention")
              return (
                player.firstDay >= range.from &&
                matchesReturn(player, q, limits)
              );
            switch (q.metric) {
              case "newPlayers":
                return player.firstDay >= (q.day ?? range.from);
              case "returningPlayers":
                return player.firstDay < (q.day ?? range.from);
              case "activeHours":
                return totals.active > 0;
              case "connectedHours":
                return totals.connected > 0;
              case "sessions":
                return totals.sessions.size > 0;
              case "players":
                return true;
            }
          },
          q.sort,
        )
      : [];
  const offset = (q.page - 1) * EXPLORE_PAGE_SIZE;
  return {
    asOf: now,
    ...limits,
    current,
    engagement:
      q.section === "activity" ? engagement(db, buckets, range, limits) : null,
    previous,
    days,
    community:
      q.section === "community"
        ? community(db, buckets.current.keys(), range, now)
        : null,
    acquisition:
      q.section === "acquisition"
        ? {
            sources: joinSources(db, range.from, range.to),
            web: { visits: null, copies: null, coverage: "unavailable" },
          }
        : null,
    cohorts: groupCohorts(newcomers, limits),
    rates: rates(newcomers, limits),
    previousRates: rates(priorNewcomers, limits),
    comparisons: compareMilestones(newcomers, limits),
    features: adoption(db, buckets.players, range, today),
    total: rows.length,
    rows: rows.slice(offset, offset + EXPLORE_PAGE_SIZE),
  };
}
