import type { Database } from "bun:sqlite";
import {
  HISTORY_PAGE_SIZE,
  type PlayerHistoryFilters,
  type PlayerHistoryResponse,
} from "@shepherdjerred/storm-stats/shared/player-history.ts";
import { loadServerState } from "@shepherdjerred/storm-stats/server/player-activity.ts";
import { toSessionSummaries } from "./players/session-summaries.ts";
import type { SessionRow } from "@shepherdjerred/storm-stats/server/schema.ts";
import {
  DAY_MS,
  HOUR_MS,
  toPacificParts,
} from "@shepherdjerred/storm-stats/server/time.ts";
import { findPlayerRowByIdOrName } from "./players.ts";

const ORDERS: Record<PlayerHistoryFilters["sort"], string> = {
  newest: "started_at DESC",
  oldest: "started_at ASC",
  active: "active_ms DESC, started_at DESC",
  pvp: "pvp_kills DESC, started_at DESC",
  mobs: "mob_kills DESC, started_at DESC",
};

/** 08:00 UTC is 00:00 or 01:00 Pacific, before either DST transition. */
function pacificMidnight(day: string, tomorrow = false): string {
  const utc = Date.parse(`${day}T08:00:00Z`) + (tomorrow ? DAY_MS : 0);
  return new Date(utc - toPacificParts(utc).hour * HOUR_MS).toISOString();
}

function sessionSelection(uuid: string, filters: PlayerHistoryFilters) {
  const conditions = ["player_uuid = ?"];
  const values = [uuid];
  if (filters.from !== undefined) {
    conditions.push("started_at >= ?");
    values.push(pacificMidnight(filters.from));
  }
  if (filters.to !== undefined) {
    conditions.push("started_at < ?");
    values.push(pacificMidnight(filters.to, true));
  }
  if (filters.platform !== undefined) {
    conditions.push("platform = ?");
    values.push(filters.platform);
  }
  const visits: string[] = [];
  if (filters.world !== undefined) {
    visits.push("world = ?");
    values.push(filters.world);
  }
  if (filters.mode !== undefined) {
    visits.push("mode = ?");
    values.push(filters.mode);
  }
  if (visits.length > 0) {
    conditions.push(`EXISTS (SELECT 1 FROM session_intervals AS visit
       WHERE visit.session_id = sessions.session_id AND ${visits.join(" AND ")})`);
  }
  return { where: conditions.join(" AND "), values };
}

type Highlights = Omit<PlayerHistoryResponse, "sessions" | "page">;

export function queryPlayerHistory(
  db: Database,
  id: string,
  filters: PlayerHistoryFilters,
  nowIso: string,
): PlayerHistoryResponse | null {
  const player = findPlayerRowByIdOrName(db, id);
  if (player === null) return null;
  const { where, values } = sessionSelection(player.uuid, filters);
  const highlights = db
    .query<Highlights, string[]>(
      `SELECT COUNT(*) AS total, MAX(active_ms) AS bestActiveMs,
              MAX(pvp_kills) AS bestPvpKills, MAX(mob_kills) AS bestMobKills
       FROM sessions WHERE ${where}`,
    )
    .get(...values);
  if (highlights === null) throw new Error("Missing session aggregate");
  const pages = Math.max(1, Math.ceil(highlights.total / HISTORY_PAGE_SIZE));
  const page = Math.min(pages, filters.page);
  const rows = db
    .query<SessionRow, (string | number)[]>(
      `SELECT * FROM sessions WHERE ${where}
       ORDER BY ${ORDERS[filters.sort]}, session_id ASC LIMIT ? OFFSET ?`,
    )
    .all(...values, HISTORY_PAGE_SIZE, (page - 1) * HISTORY_PAGE_SIZE);
  const { onlineByUuid } = loadServerState(db, nowIso);
  return {
    ...highlights,
    page,
    sessions: toSessionSummaries(db, rows, onlineByUuid),
  };
}
