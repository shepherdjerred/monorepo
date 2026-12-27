import {
  MILESTONES,
  type ExploreQuery,
  type ExploreResponse,
  type Horizon,
  type ReturnRate,
} from "@shepherdjerred/storm-stats/shared/explore.ts";
import {
  addCalendarDays,
  mondayOfCalendarDay,
  safePercent,
} from "@shepherdjerred/storm-stats/server/time.ts";
import type { Coverage, ExplorerPlayer } from "./explore-activity.ts";

type Observation =
  | { status: "pending" | "unavailable" }
  | { status: "live" | "complete"; returned: boolean };

// Exact Pacific day after first seen, or calendar week after the Monday of
// first seen. Only the return window needs to be covered by session telemetry.
function observe(
  player: ExplorerPlayer,
  horizon: Horizon,
  limits: Coverage,
): Observation {
  const weekly = horizon.startsWith("w");
  const offset = Number(horizon.slice(1));
  const start = weekly
    ? addCalendarDays(mondayOfCalendarDay(player.firstDay), offset * 7)
    : addCalendarDays(player.firstDay, offset);
  const end = weekly ? addCalendarDays(start, 6) : start;
  if (start > limits.today) return { status: "pending" };
  if (
    limits.trackedFrom === null ||
    limits.observedThrough === null ||
    start < limits.trackedFrom ||
    start > limits.observedThrough
  )
    return { status: "unavailable" };
  const live =
    end >= limits.today ||
    end >= limits.observedThrough ||
    start === limits.trackedFrom;
  for (let day = start; day <= end; day = addCalendarDays(day, 1)) {
    if (player.attendance.has(day))
      return { status: live ? "live" : "complete", returned: true };
  }
  return { status: live ? "live" : "complete", returned: false };
}

function rate(
  players: ExplorerPlayer[],
  horizon: Horizon,
  limits: Coverage,
): ReturnRate {
  const counts: ReturnRate = {
    live: 0,
    pending: 0,
    unavailable: 0,
    eligible: 0,
    returned: 0,
    percent: null,
  };
  for (const player of players) {
    const observation = observe(player, horizon, limits);
    if ("returned" in observation) {
      counts.eligible++;
      if (observation.status === "live") counts.live++;
      if (observation.returned) counts.returned++;
    } else counts[observation.status]++;
  }
  if (counts.eligible > 0)
    counts.percent = safePercent(counts.returned, counts.eligible);
  return counts;
}

export function rates(
  players: ExplorerPlayer[],
  limits: Coverage,
): ExploreResponse["rates"] {
  return {
    d1: rate(players, "d1", limits),
    d7: rate(players, "d7", limits),
    d30: rate(players, "d30", limits),
    w1: rate(players, "w1", limits),
    w2: rate(players, "w2", limits),
    w4: rate(players, "w4", limits),
  };
}

export function groupCohorts(
  players: ExplorerPlayer[],
  limits: Coverage,
): ExploreResponse["cohorts"] {
  const groups = new Map<string, ExplorerPlayer[]>();
  for (const player of players) {
    const week = mondayOfCalendarDay(player.firstDay);
    const group = groups.get(week) ?? [];
    group.push(player);
    groups.set(week, group);
  }
  return [...groups]
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([week, group]) => ({
      week,
      size: group.length,
      rates: rates(group, limits),
    }));
}

export function compareMilestones(
  players: ExplorerPlayer[],
  limits: Coverage,
): ExploreResponse["comparisons"] {
  return MILESTONES.flatMap((milestone) =>
    (["yes", "no", "unknown"] as const).map((outcome) => {
      const group = players.filter(
        (player) => player.milestones[milestone] === outcome,
      );
      return {
        milestone,
        outcome,
        size: group.length,
        d7: rate(group, "d7", limits),
      };
    }),
  );
}

export function matchesReturn(
  player: ExplorerPlayer,
  q: ExploreQuery,
  limits: Coverage,
): boolean {
  if (
    q.cohort !== undefined &&
    mondayOfCalendarDay(player.firstDay) !== q.cohort
  )
    return false;
  if (!q.horizon) return true;
  const observation = observe(player, q.horizon, limits);
  return (
    "returned" in observation &&
    (q.result === "eligible" ||
      observation.returned === (q.result !== "absent"))
  );
}
