import type { Database } from "bun:sqlite";
import type {
  FirstSessionEngagement,
  PunchcardCell,
  RetentionCohortRow,
} from "@shepherdjerred/storm-stats/shared/contract.ts";
import type { OnlineActivityResponse } from "@shepherdjerred/storm-stats/shared/activity-contract.ts";
import {
  ANALYTICS_EXCLUDED_UUIDS_SQL_LIST,
  filterHumanEntries,
} from "@shepherdjerred/storm-stats/server/hygiene.ts";
import type { PlayerCalendarDay } from "@shepherdjerred/storm-stats/shared/player-contract.ts";
import {
  loadAllPlayerActivityScores,
  summarizePlayerbaseGroups,
} from "@shepherdjerred/storm-stats/server/player-activity.ts";
import { buildNewPlayerJourney } from "./new-player-journey.ts";
import { buildDailyActivitySeries } from "./overview.ts";
import {
  MINUTE_MS,
  PACIFIC_TIME_ZONE,
  addCalendarDays,
  buildCalendarDaySeries,
  mondayOfCalendarDay,
  msToHours,
  msToMinutes,
  safePercent,
  toPacificDay,
} from "@shepherdjerred/storm-stats/server/time.ts";

export function buildPlayerCalendar365d(
  db: Database,
  playerUuid: string,
  todayPacific: string,
): PlayerCalendarDay[] {
  const days = buildCalendarDaySeries(todayPacific, 365);
  const startDay = days[0] ?? todayPacific;
  const byDay = new Map<
    string,
    { connectedMs: number; activeMs: number; sessions: Set<string> }
  >();

  const intervals = db
    .query<
      {
        pacific_day: string;
        session_id: string;
        connected_ms: number;
        active_ms: number;
      },
      [string, string, string]
    >(
      `SELECT pacific_day, session_id, connected_ms, active_ms
       FROM session_intervals
       WHERE player_uuid = ? AND pacific_day >= ? AND pacific_day <= ?`,
    )
    .all(playerUuid, startDay, todayPacific);

  for (const row of intervals) {
    let entry = byDay.get(row.pacific_day);
    if (entry === undefined) {
      entry = { connectedMs: 0, activeMs: 0, sessions: new Set<string>() };
      byDay.set(row.pacific_day, entry);
    }
    entry.connectedMs += row.connected_ms;
    entry.activeMs += row.active_ms;
    entry.sessions.add(row.session_id);
  }

  const remainders = db
    .query<
      { session_id: string; ref_at: string; rem_c: number; rem_a: number },
      [string]
    >(
      `SELECT session_id,
              COALESCE(ended_at, started_at) AS ref_at,
              MAX(0, connected_ms - interval_connected_ms) AS rem_c,
              MAX(0, active_ms - interval_active_ms) AS rem_a
       FROM sessions
       WHERE player_uuid = ?
         AND (connected_ms > interval_connected_ms OR interval_connected_ms = 0)`,
    )
    .all(playerUuid);

  for (const s of remainders) {
    const day = toPacificDay(s.ref_at);
    if (day < startDay || day > todayPacific) {
      continue;
    }
    let entry = byDay.get(day);
    if (entry === undefined) {
      entry = { connectedMs: 0, activeMs: 0, sessions: new Set<string>() };
      byDay.set(day, entry);
    }
    entry.connectedMs += s.rem_c;
    entry.activeMs += s.rem_a;
    entry.sessions.add(s.session_id);
  }

  return days.map((day) => {
    const entry = byDay.get(day);
    return {
      day,
      connectedHours: msToHours(entry?.connectedMs ?? 0),
      activeHours: msToHours(entry?.activeMs ?? 0),
      sessions: entry?.sessions.size ?? 0,
    };
  });
}

function buildPunchcard(db: Database): PunchcardCell[] {
  const rows = db
    .query<
      {
        pacific_dow: number;
        pacific_hour: number;
        active_ms: number;
        players: number;
        sessions: number;
      },
      []
    >(
      `SELECT pacific_dow,
              pacific_hour,
              SUM(active_ms) AS active_ms,
              COUNT(DISTINCT player_uuid) AS players,
              COUNT(DISTINCT session_id) AS sessions
       FROM session_intervals
       WHERE player_uuid NOT IN (${ANALYTICS_EXCLUDED_UUIDS_SQL_LIST})
       GROUP BY pacific_dow, pacific_hour`,
    )
    .all();

  const byKey = new Map<string, (typeof rows)[number]>();
  for (const row of rows) {
    byKey.set(`${String(row.pacific_dow)}:${String(row.pacific_hour)}`, row);
  }

  const cells: PunchcardCell[] = [];
  for (let dayOfWeek = 0; dayOfWeek < 7; dayOfWeek += 1) {
    for (let hour = 0; hour < 24; hour += 1) {
      const found = byKey.get(`${String(dayOfWeek)}:${String(hour)}`);
      cells.push({
        dayOfWeek,
        hour,
        activeHours: msToHours(found?.active_ms ?? 0),
        uniquePlayers: found?.players ?? 0,
        sessions: found?.sessions ?? 0,
      });
    }
  }
  return cells;
}

function hasAnyDayInWindow(
  days: ReadonlySet<string> | undefined,
  startDay: string,
  endDay: string,
): boolean {
  if (days === undefined) {
    return false;
  }
  for (const d of days) {
    if (d >= startDay && d <= endDay) {
      return true;
    }
  }
  return false;
}

function addPlayerActiveDay(
  map: Map<string, Set<string>>,
  playerUuid: string,
  day: string,
): void {
  let set = map.get(playerUuid);
  if (set === undefined) {
    set = new Set<string>();
    map.set(playerUuid, set);
  }
  set.add(day);
}

function buildRetentionCohorts(
  db: Database,
  todayPacific: string,
): RetentionCohortRow[] {
  const currentMonday = mondayOfCalendarDay(todayPacific);
  const cohortWeeks: string[] = [];
  for (let i = 11; i >= 0; i -= 1) {
    cohortWeeks.push(addCalendarDays(currentMonday, -i * 7));
  }
  const earliestCohort = cohortWeeks[0] ?? currentMonday;

  const players = db
    .query<{ uuid: string; first_seen_at: string }, []>(
      `SELECT uuid, first_seen_at FROM players
       WHERE uuid NOT IN (${ANALYTICS_EXCLUDED_UUIDS_SQL_LIST})`,
    )
    .all();

  const cohortMembers = new Map<string, string[]>();
  for (const w of cohortWeeks) {
    cohortMembers.set(w, []);
  }
  for (const p of players) {
    const monday = mondayOfCalendarDay(toPacificDay(p.first_seen_at));
    cohortMembers.get(monday)?.push(p.uuid);
  }

  const activeDaysByPlayer = new Map<string, Set<string>>();
  const intervalDays = db
    .query<{ player_uuid: string; pacific_day: string }, [string]>(
      `SELECT DISTINCT player_uuid, pacific_day
       FROM session_intervals
       WHERE pacific_day >= ?
         AND player_uuid NOT IN (${ANALYTICS_EXCLUDED_UUIDS_SQL_LIST})`,
    )
    .all(earliestCohort);
  for (const row of intervalDays) {
    addPlayerActiveDay(activeDaysByPlayer, row.player_uuid, row.pacific_day);
  }

  const sessionDays = db
    .query<{ player_uuid: string; started_at: string }, []>(
      `SELECT player_uuid, started_at FROM sessions
       WHERE player_uuid NOT IN (${ANALYTICS_EXCLUDED_UUIDS_SQL_LIST})`,
    )
    .all();
  for (const row of sessionDays) {
    const day = toPacificDay(row.started_at);
    if (day >= earliestCohort) {
      addPlayerActiveDay(activeDaysByPlayer, row.player_uuid, day);
    }
  }

  return cohortWeeks.map((cohortWeek) => {
    const members = cohortMembers.get(cohortWeek) ?? [];
    const w1Start = addCalendarDays(cohortWeek, 7);
    const w1End = addCalendarDays(cohortWeek, 13);
    const w2Start = addCalendarDays(cohortWeek, 14);
    const w2End = addCalendarDays(cohortWeek, 20);
    const w4Start = addCalendarDays(cohortWeek, 28);
    const w4End = addCalendarDays(cohortWeek, 34);

    let week1Retained = 0;
    let week2Retained = 0;
    let week4Retained = 0;
    for (const uuid of members) {
      const seen = activeDaysByPlayer.get(uuid);
      if (hasAnyDayInWindow(seen, w1Start, w1End)) {
        week1Retained += 1;
      }
      if (hasAnyDayInWindow(seen, w2Start, w2End)) {
        week2Retained += 1;
      }
      if (hasAnyDayInWindow(seen, w4Start, w4End)) {
        week4Retained += 1;
      }
    }
    const newPlayers = members.length;
    return {
      cohortWeek,
      newPlayers,
      week1Retained,
      week2Retained,
      week4Retained,
      week1Percent: safePercent(week1Retained, newPlayers),
      week2Percent: safePercent(week2Retained, newPlayers),
      week4Percent: safePercent(week4Retained, newPlayers),
    };
  });
}

function buildFirstSessionEngagement(db: Database): FirstSessionEngagement {
  const firstSessions = db
    .query<{ active_ms: number; ongoing: number }, []>(
      `SELECT active_ms, ongoing
       FROM (
         SELECT active_ms,
                ongoing,
                ROW_NUMBER() OVER (
                  PARTITION BY player_uuid
                  ORDER BY started_at ASC, session_id ASC
                ) AS rn
         FROM sessions
         WHERE player_uuid NOT IN (${ANALYTICS_EXCLUDED_UUIDS_SQL_LIST})
       )
       WHERE rn = 1 AND ongoing = 0`,
    )
    .all();

  const completedFirstSessions = firstSessions.length;
  if (completedFirstSessions === 0) {
    return {
      completedFirstSessions: 0,
      meanActiveMinutes: 0,
      reachedTenActiveMinutes: 0,
      tenMinutePercent: 0,
    };
  }
  let sumActiveMs = 0;
  let reachedTen = 0;
  const tenMinutesMs = 10 * MINUTE_MS;
  for (const row of firstSessions) {
    sumActiveMs += row.active_ms;
    if (row.active_ms >= tenMinutesMs) {
      reachedTen += 1;
    }
  }
  return {
    completedFirstSessions,
    meanActiveMinutes: msToMinutes(sumActiveMs / completedFirstSessions),
    reachedTenActiveMinutes: reachedTen,
    tenMinutePercent: safePercent(reachedTen, completedFirstSessions),
  };
}

export function queryOnlineActivity(
  db: Database,
  nowIso: string,
): OnlineActivityResponse {
  const todayPacific = toPacificDay(nowIso);
  const activityScores = loadAllPlayerActivityScores(db, nowIso);

  return {
    generatedAt: nowIso,
    timeZone: PACIFIC_TIME_ZONE,
    dailySeries180d: buildDailyActivitySeries(db, todayPacific, 180),
    punchcard: buildPunchcard(db),
    calendar730d: buildDailyActivitySeries(db, todayPacific, 730),
    playerbaseGroups: summarizePlayerbaseGroups(
      filterHumanEntries(activityScores),
    ),
    retentionCohorts: buildRetentionCohorts(db, todayPacific),
    firstSessionEngagement: buildFirstSessionEngagement(db),
    newPlayerJourney: buildNewPlayerJourney(db, todayPacific),
  };
}
