import type { Database } from "bun:sqlite";
import type { ExploreResponse } from "@shepherdjerred/storm-stats/shared/explore.ts";
import {
  addCalendarDays,
  MINUTE_MS,
  round2,
  toPacificDay,
} from "@shepherdjerred/storm-stats/server/time.ts";
import type {
  buildBuckets,
  Coverage,
  ExplorerPlayer,
} from "./explore-activity.ts";

type Period = { from: string; to: string };
type Engagement = NonNullable<ExploreResponse["engagement"]>;

function distribution(samples: number[]) {
  samples.sort((a, b) => a - b);
  function quantile(fraction: number) {
    const slot = (samples.length - 1) * fraction;
    const lower = Math.floor(slot);
    const a = samples[lower];
    const b = samples[Math.ceil(slot)];
    if (a === undefined || b === undefined) return null;
    return round2(a + (b - a) * (slot - lower));
  }
  return { samples: samples.length, median: quantile(0.5), p90: quantile(0.9) };
}

function visitSpan(player: ExplorerPlayer, period: Period) {
  let first: string | undefined;
  let last: string | undefined;
  for (const date of player.attendance) {
    if (date < period.from || date > period.to) continue;
    if (first === undefined || date < first) first = date;
    if (last === undefined || date > last) last = date;
  }
  return { first, last };
}

function observeAbsence(
  player: ExplorerPlayer,
  period: Period,
  limits: Coverage,
  stats: Pick<Engagement, "reactivated" | "noReturn">,
) {
  if (limits.trackedFrom === null || limits.observedThrough === null) return;
  const { first, last } = visitSpan(player, period);
  if (first === undefined || last === undefined) return;
  const before = addCalendarDays(first, -30);
  if (player.firstDay < period.from && before > limits.trackedFrom) {
    stats.reactivated.eligible++;
    const returned =
      player.firstDay < before &&
      ![...player.attendance].some((day) => day >= before && day < first);
    if (returned) stats.reactivated.players++;
  }
  const after = addCalendarDays(last, 30);
  if (after < limits.today && after < limits.observedThrough) {
    stats.noReturn.eligible++;
    if (![...player.attendance].some((day) => day > last && day <= after))
      stats.noReturn.players++;
  }
}

function completedVisits(
  db: Database,
  players: Map<string, ExplorerPlayer>,
  { from, to }: Period,
) {
  const durations: number[] = [];
  const visits = db.query<
    { started_at: string; connected_ms: number; player_uuid: string },
    [string, string]
  >(`
    SELECT started_at,connected_ms,player_uuid FROM sessions
    WHERE started_at>=? AND started_at<? AND ongoing=0 AND ended_at IS NOT NULL`);
  for (const visit of visits.iterate(from, addCalendarDays(to, 2))) {
    if (!players.has(visit.player_uuid)) continue;
    const day = toPacificDay(visit.started_at);
    if (day >= from && day <= to)
      durations.push(visit.connected_ms / MINUTE_MS);
  }
  return distribution(durations);
}

export function engagement(
  db: Database,
  buckets: ReturnType<typeof buildBuckets>,
  period: Period,
  limits: Coverage,
): Engagement {
  const progress: number[] = [];
  const quests: number[] = [];
  const activation: number[] = [];
  const absence = {
    reactivated: { eligible: 0, players: 0 },
    noReturn: { eligible: 0, players: 0 },
  };
  // Read only the first session of a new player who reached the threshold.
  // The sample end is the first time the threshold was actually observed.
  const firstSamples = db.query<
    { active_ms: number; ended_at: string },
    [string]
  >(
    "SELECT active_ms,ended_at FROM session_intervals WHERE session_id=? ORDER BY ended_at,event_id",
  );
  for (const player of buckets.current.keys()) {
    if (player.powerLevel !== null) progress.push(player.powerLevel);
    if (player.quests !== null) quests.push(player.quests);
    observeAbsence(player, period, limits, absence);
    if (
      player.firstDay < period.from ||
      player.milestones.ten !== "yes" ||
      player.firstSession === null ||
      player.startedAt === null
    )
      continue;
    let active = 0;
    for (const interval of firstSamples.iterate(player.firstSession)) {
      active += interval.active_ms;
      if (active >= 10 * MINUTE_MS) {
        activation.push(
          (Date.parse(interval.ended_at) - Date.parse(player.startedAt)) /
            MINUTE_MS,
        );
        break;
      }
    }
  }
  return {
    completedMinutes: completedVisits(db, buckets.players, period),
    activationMinutes: distribution(activation),
    powerLevel: distribution(progress),
    quests: distribution(quests),
    ...absence,
  };
}
