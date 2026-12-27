import type { Database } from "bun:sqlite";
import type { Platform } from "@shepherdjerred/storm-stats/shared/contract.ts";
import type {
  ExploreQuery,
  ExploreResponse,
  Milestone,
} from "@shepherdjerred/storm-stats/shared/explore.ts";
import { ANALYTICS_EXCLUDED_UUIDS_SQL_LIST } from "@shepherdjerred/storm-stats/server/hygiene.ts";
import { loadAllPlayerActivityScores } from "@shepherdjerred/storm-stats/server/player-activity.ts";
import {
  addCalendarDays,
  DAY_MS,
  MINUTE_MS,
  msToHours,
  toPacificDay,
} from "@shepherdjerred/storm-stats/server/time.ts";

type Period = { from: string; to: string };
export type Coverage = Pick<
  ExploreResponse,
  "trackedFrom" | "observedThrough" | "today"
>;

export function periods(q: ExploreQuery, today: string) {
  const to =
    q.to ??
    (q.range === "yesterday" || q.range === "7full"
      ? addCalendarDays(today, -1)
      : today);
  const days =
    q.from === undefined
      ? { today: 1, yesterday: 1, "7full": 7, "7d": 7, "30d": 30, "90d": 90 }[
          q.range ?? "7d"
        ]
      : 1 + (Date.parse(to) - Date.parse(q.from)) / DAY_MS;
  const from = addCalendarDays(to, 1 - days);
  return {
    from,
    to,
    days,
    previousFrom: addCalendarDays(from, -days),
    previousTo: addCalendarDays(from, -1),
  };
}

export function extent(db: Database, today: string): Coverage {
  const row = db
    .query<{ first: string | null; last: string | null }, []>(`
    SELECT MIN(started_at) first, MAX(COALESCE(ended_at,started_at)) last
    FROM sessions WHERE player_uuid NOT IN (${ANALYTICS_EXCLUDED_UUIDS_SQL_LIST})`)
    .get();
  const ingest = db
    .query<{ last_ingest_at: string | null }, []>(
      "SELECT last_ingest_at FROM server_state WHERE id=1",
    )
    .get();
  const last = ingest?.last_ingest_at ?? row?.last;
  return {
    today,
    trackedFrom:
      row?.first !== undefined && row.first !== null
        ? toPacificDay(row.first)
        : null,
    observedThrough:
      last !== undefined && last !== null ? toPacificDay(last) : null,
  };
}

export function coverage(
  { from, to }: Period,
  { trackedFrom, observedThrough, today }: Coverage,
): ExploreResponse["current"]["coverage"] {
  if (
    trackedFrom === null ||
    observedThrough === null ||
    from > observedThrough ||
    to < trackedFrom
  )
    return "unavailable";
  return from <= trackedFrom || to >= today || to >= observedThrough
    ? "partial"
    : "complete";
}

type PlayerRow = {
  uuid: string;
  name: string;
  platform: Platform;
  first_seen_at: string;
  quests_completed: number | null;
  power_level: number | null;
  session_id: string | null;
  town_name: string | null;
  left_spawn_at: string | null;
  tracked_since: string | null;
  started_at: string | null;
  active_ms: number | null;
  ongoing: number | null;
};
export type ExplorerPlayer = {
  uuid: string;
  name: string;
  platform: Platform;
  firstDay: string;
  firstSession: string | null;
  startedAt: string | null;
  powerLevel: number | null;
  quests: number | null;
  milestones: Record<Milestone, "yes" | "no" | "unknown">;
  attendance: Set<string>;
};

function milestones(
  row: PlayerRow,
  firstDay: string,
  journeyStart: string | null,
): ExplorerPlayer["milestones"] {
  const hasVisit =
    row.started_at !== null && toPacificDay(row.started_at) === firstDay;
  const ten = (row.active_ms ?? 0) >= 10 * MINUTE_MS;
  return {
    ten:
      !hasVisit || (!ten && row.ongoing === 1) ? "unknown" : ten ? "yes" : "no",
    spawn:
      journeyStart === null ||
      row.tracked_since === null ||
      row.first_seen_at < journeyStart
        ? "unknown"
        : row.left_spawn_at === null
          ? "no"
          : "yes",
    town:
      row.quests_completed === null
        ? "unknown"
        : row.town_name === null
          ? "no"
          : "yes",
    quest:
      row.quests_completed === null
        ? "unknown"
        : row.quests_completed > 0
          ? "yes"
          : "no",
  };
}

function loadPlayers(db: Database, q: ExploreQuery, now: string) {
  const scores = q.group ? loadAllPlayerActivityScores(db, now) : undefined;
  const start = db
    .query<{ start: string | null }, []>(
      "SELECT MIN(tracked_since) start FROM player_journey",
    )
    .get();
  const rows = db
    .query<PlayerRow, []>(`
    SELECT p.uuid,p.name,p.platform,p.first_seen_at,g.quests_completed,g.town_name,g.power_level,s.session_id,
           j.left_spawn_at,j.tracked_since,s.started_at,s.active_ms,s.ongoing
    FROM players p
    LEFT JOIN player_gameplay g ON g.player_uuid=p.uuid
    LEFT JOIN player_journey j ON j.player_uuid=p.uuid
    LEFT JOIN sessions s ON s.session_id = (
      SELECT session_id FROM sessions WHERE player_uuid=p.uuid ORDER BY started_at,session_id LIMIT 1
    )
    WHERE p.uuid NOT IN (${ANALYTICS_EXCLUDED_UUIDS_SQL_LIST})`)
    .all();
  const players = new Map<string, ExplorerPlayer>();
  for (const row of rows) {
    if (q.platform && q.platform !== row.platform) continue;
    if (q.group && q.group !== scores?.get(row.uuid)?.activityGroup) continue;
    const firstDay = toPacificDay(row.first_seen_at);
    const outcomes = milestones(row, firstDay, start?.start ?? null);
    if (q.milestone && outcomes[q.milestone] !== q.outcome) continue;
    players.set(row.uuid, {
      uuid: row.uuid,
      name: row.name,
      platform: row.platform,
      firstDay,
      firstSession: row.session_id,
      startedAt: row.started_at,
      powerLevel: row.power_level,
      quests: row.quests_completed,
      milestones: outcomes,
      attendance: new Set(),
    });
  }
  return players;
}

type Totals = { active: number; connected: number; sessions: Set<string> };
type Bucket = Map<ExplorerPlayer, Totals>;
type Entry = {
  player_uuid: string;
  session_id: string;
  active: number;
  connected: number;
};

function credit(bucket: Bucket, player: ExplorerPlayer, entry?: Entry): void {
  const totals = bucket.get(player) ?? {
    active: 0,
    connected: 0,
    sessions: new Set<string>(),
  };
  if (entry) {
    totals.active += entry.active;
    totals.connected += entry.connected;
    totals.sessions.add(entry.session_id);
  }
  bucket.set(player, totals);
}

// Aggregate once per session and Pacific day. Keep the overlap as distinct
// session IDs so a midnight crossing is one visit in the period total.
export function buildBuckets(
  db: Database,
  q: ExploreQuery,
  now: string,
  range: ReturnType<typeof periods>,
) {
  const players = loadPlayers(db, q, now);
  const current: Bucket = new Map();
  const previous: Bucket = new Map();
  const days = new Map<string, Bucket>();
  function visit(day: string, player: ExplorerPlayer, entry?: Entry) {
    if (day < range.previousFrom) return;
    if (day > range.to) return;
    const daily = days.get(day) ?? new Map<ExplorerPlayer, Totals>();
    days.set(day, daily);
    credit(daily, player, entry);
    credit(day < range.from ? previous : current, player, entry);
  }
  for (const player of players.values()) visit(player.firstDay, player);
  const limit = addCalendarDays(range.to, 34);
  const lookback = addCalendarDays(range.from, -30);
  const start = lookback < range.previousFrom ? lookback : range.previousFrom;
  const intervals = db
    .query<Entry & { pacific_day: string }, [string, string]>(`
    SELECT pacific_day,session_id,player_uuid,SUM(active_ms) active,SUM(connected_ms) connected
    FROM session_intervals WHERE pacific_day BETWEEN ? AND ?
    GROUP BY pacific_day,session_id,player_uuid`)
    .iterate(start, limit);
  for (const row of intervals) {
    const player = players.get(row.player_uuid);
    if (player) {
      player.attendance.add(row.pacific_day);
      visit(row.pacific_day, player, row);
    }
  }
  // Retention uses session starts and interval days, never a synthetic end
  // date used to allocate leftover time from clients without intervals.
  const starts = db
    .query<{ player_uuid: string; started_at: string }, [string, string]>(
      "SELECT player_uuid,started_at FROM sessions WHERE started_at >= ? AND started_at < ?",
    )
    .iterate(start, addCalendarDays(limit, 2));
  for (const row of starts)
    players.get(row.player_uuid)?.attendance.add(toPacificDay(row.started_at));
  const remainder = db
    .query<Entry & { at_time: string }, [string, string]>(`
    SELECT session_id,player_uuid,COALESCE(ended_at,started_at) at_time,
         MAX(0,active_ms-interval_active_ms) active, MAX(0,connected_ms-interval_connected_ms) connected
    FROM sessions WHERE (connected_ms > interval_connected_ms OR interval_connected_ms = 0)
      AND COALESCE(ended_at,started_at) >= ? AND COALESCE(ended_at,started_at) < ?`)
    .all(range.previousFrom, addCalendarDays(limit, 2));
  for (const row of remainder) {
    const player = players.get(row.player_uuid);
    if (player) visit(toPacificDay(row.at_time), player, row);
  }
  return { players, current, previous, days };
}

export function summarize(
  bucket: Bucket | undefined,
  from: string,
  to: string,
  limits: Coverage,
): ExploreResponse["current"] {
  let active = 0,
    connected = 0,
    newPlayers = 0,
    sessions = 0;
  for (const [player, totals] of bucket ?? []) {
    if (player.firstDay >= from && player.firstDay <= to) newPlayers++;
    active += totals.active;
    connected += totals.connected;
    sessions += totals.sessions.size;
  }
  const players = bucket?.size ?? 0;
  const status = coverage({ from, to }, limits);
  // First-seen imports can establish a visit with no session telemetry.
  const missing = sessions === 0 && (status === "unavailable" || players > 0);
  return {
    from,
    to,
    coverage: status === "unavailable" && players > 0 ? "partial" : status,
    players,
    sessions: missing ? null : sessions,
    newPlayers,
    returningPlayers: players - newPlayers,
    activeHours: missing ? null : msToHours(active),
    connectedHours: missing ? null : msToHours(connected),
  };
}

export function listPlayers(
  bucket: Bucket,
  include: (player: ExplorerPlayer, totals: Totals) => boolean,
  sort: ExploreQuery["sort"],
): ExploreResponse["rows"] {
  return [...bucket]
    .filter(([player, totals]) => include(player, totals))
    .sort(([a, x], [b, y]) => {
      const order =
        sort === "recent"
          ? b.firstDay.localeCompare(a.firstDay)
          : sort === "sessions"
            ? y.sessions.size - x.sessions.size
            : sort === "hours"
              ? y.active - x.active
              : 0;
      return (
        order || a.name.localeCompare(b.name) || a.uuid.localeCompare(b.uuid)
      );
    })
    .map(([player, totals]) => ({
      uuid: player.uuid,
      name: player.name,
      platform: player.platform,
      firstDay: player.firstDay,
      activeHours: totals.sessions.size === 0 ? null : msToHours(totals.active),
      connectedHours:
        totals.sessions.size === 0 ? null : msToHours(totals.connected),
      sessions: totals.sessions.size === 0 ? null : totals.sessions.size,
    }));
}
