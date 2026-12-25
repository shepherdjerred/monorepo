/**
 * The only code that touches `staff_records`. Nothing here joins another
 * table, so the table can move to its own database file (AI-2236). Ingest still
 * calls the write functions inside its own transaction.
 */
import type { Database } from "bun:sqlite";
import { z } from "zod";
import {
  STAFF_RECORD_RETENTION_DAYS,
  type StaffRetentionMode,
  type StaffRetentionPage,
} from "@shepherdjerred/storm-stats/shared/staff-retention.ts";

/** Staff read a long record in parts of this many characters. */
const PART_CHARS = 4096;
const PART_COUNT = `(length(payload_json) + ${String(PART_CHARS - 1)}) / ${String(PART_CHARS)}`;
const DAY_MS = 24 * 60 * 60 * 1000;
/**
 * Rows one retention call examines; small, because it blocks event intake.
 * Deleting costs far more a row than counting: each row also leaves an index
 * ordered by random id.
 */
const REPORT_PAGE_ROWS = 500;
export const STAFF_RETENTION_DELETE_ROWS = 100;

export function initializeStaffRecordsSchema(db: Database): void {
  db.run(`CREATE TABLE IF NOT EXISTS staff_records (
    event_id TEXT PRIMARY KEY,
    player_uuid TEXT NOT NULL,
    occurred_at TEXT NOT NULL,
    payload_json TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS staff_records_player_time
    ON staff_records(player_uuid, occurred_at DESC);`);
}

export function insertStaffRecord(
  db: Database,
  event: {
    readonly eventId: string;
    readonly playerUuid: string;
    readonly occurredAt: string;
  },
): void {
  db.query(
    "INSERT INTO staff_records (event_id, player_uuid, occurred_at, payload_json) VALUES (?, ?, ?, ?)",
  ).run(
    event.eventId,
    event.playerUuid,
    event.occurredAt,
    JSON.stringify(event),
  );
}

export function deleteResetModeration(
  db: Database,
  reset: {
    readonly source: string;
    readonly playerUuid: string;
    readonly sourceSequence: number;
  },
): void {
  db.query(
    `DELETE FROM staff_records WHERE json_extract(payload_json, '$.type') = 'staff_moderation'
      AND json_extract(payload_json, '$.source') = ? AND (player_uuid = ? OR (? = 'essentials' AND json_extract(payload_json, '$.actorUuid') = ?))
      AND json_extract(payload_json, '$.sourceSequence') <= ?`,
  ).run(
    reset.source,
    reset.playerUuid,
    reset.source,
    reset.playerUuid,
    reset.sourceSequence,
  );
}

export function deleteResetEvidence(
  db: Database,
  reset: { readonly playerUuid: string; readonly sourceSequence: number },
): void {
  db.query(
    `DELETE FROM staff_records WHERE player_uuid = ? AND json_extract(payload_json, '$.type') = 'staff_evidence'
      AND json_extract(payload_json, '$.sourceSequence') <= ?`,
  ).run(reset.playerUuid, reset.sourceSequence);
}

export type StaffRecordRow = {
  readonly event_id: string;
  readonly player_uuid: string;
  readonly payload_json: string;
  readonly part_count: number;
};

export function listNewestStaffRecords(
  db: Database,
  playerUuid: string | null,
  limit: number,
): StaffRecordRow[] {
  const select = `SELECT event_id, player_uuid, payload_json, ${PART_COUNT} AS part_count FROM staff_records`;
  const order = "ORDER BY occurred_at DESC, event_id DESC LIMIT ?";
  return playerUuid === null
    ? db.query<StaffRecordRow, [number]>(`${select} ${order}`).all(limit)
    : db
        .query<StaffRecordRow, [string, number]>(
          `${select} WHERE player_uuid = ? ${order}`,
        )
        .all(playerUuid, limit);
}

/** One part of a record's JSON, or null when the record isn't stored. */
export function readStaffRecordPart(
  db: Database,
  eventId: string,
  index: number,
): { readonly count: number; readonly text: string } | null {
  return db
    .query<{ count: number; text: string }, [number, string]>(
      `SELECT ${PART_COUNT} AS count, substr(payload_json, ?, ${String(PART_CHARS)}) AS text
       FROM staff_records WHERE event_id = ?`,
    )
    .get(index * PART_CHARS + 1, eventId);
}

/** The first UTC day still kept. Everything before its midnight has expired. */
export function staffRetentionCutoffDay(now: Date): string {
  return new Date(now.getTime() - STAFF_RECORD_RETENTION_DAYS * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

const CursorSchema = z.tuple([z.string(), z.string(), z.number().int()]);
type Cursor = z.infer<typeof CursorSchema>;

/** Opaque, because it holds a player id. */
function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString("base64url");
}

/** Null when the text is not a cursor this module produced. */
export function parseStaffRetentionCursor(text: string): Cursor | null {
  try {
    const parsed = CursorSchema.safeParse(
      JSON.parse(Buffer.from(text, "base64url").toString("utf8")),
    );
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

type ExpiredRow = {
  readonly id: number;
  readonly event_id: string;
  readonly player_uuid: string;
  readonly occurred_at: string;
  readonly type: string;
};

/**
 * One page of rows older than `cutoffDay`, player by player. That is the order
 * of the existing index, so no page scans the whole table.
 */
function expiredPage(
  db: Database,
  cutoffDay: string,
  after: Cursor | null,
  limit: number,
): ExpiredRow[] {
  const rows: ExpiredRow[] = [];
  const select = `SELECT rowid AS id, event_id, player_uuid, occurred_at, json_extract(payload_json, '$.type') AS type
    FROM staff_records WHERE player_uuid = ?`;
  const order = "ORDER BY occurred_at DESC, rowid ASC LIMIT ?";
  // Stored timestamps are normalized to UTC, so text order is time order.
  const nextPlayer = db.query<{ player: string | null }, [string]>(
    "SELECT MIN(player_uuid) AS player FROM staff_records WHERE player_uuid > ?",
  );
  if (after !== null) {
    // A cursor only says where to continue; it can't move the cutoff.
    const [player, occurredAt, id] = after;
    // The rest of the timestamp the last page stopped in, then older ones.
    rows.push(
      ...db
        .query<ExpiredRow, [string, string, string, number, number]>(
          `${select} AND occurred_at = ? AND occurred_at < ? AND rowid > ? ${order}`,
        )
        .all(player, occurredAt, cutoffDay, id, limit),
    );
    rows.push(
      ...db
        .query<ExpiredRow, [string, string, string, number]>(
          `${select} AND occurred_at < ? AND occurred_at < ? ${order}`,
        )
        .all(player, occurredAt, cutoffDay, limit - rows.length),
    );
  }
  let player = nextPlayer.get(after?.[0] ?? "")?.player ?? null;
  while (player !== null && rows.length < limit) {
    rows.push(
      ...db
        .query<ExpiredRow, [string, string, number]>(
          `${select} AND occurred_at < ? ${order}`,
        )
        .all(player, cutoffDay, limit - rows.length),
    );
    player = nextPlayer.get(player)?.player ?? null;
  }
  return rows;
}

/**
 * Examines one page of expired records and, in delete mode, removes its safety
 * evidence in one short transaction. Bans, kicks, warnings and mutes are kept.
 */
export function runStaffRetentionPage(
  db: Database,
  request: {
    readonly mode: StaffRetentionMode;
    readonly cutoffDay: string;
    readonly after: Cursor | null;
    readonly limit?: number;
    /** Called in the same transaction, for what else is stored about a record. */
    readonly onDelete: (eventId: string) => void;
  },
): StaffRetentionPage {
  const { mode, cutoffDay } = request;
  const limit =
    request.limit ??
    (mode === "delete" ? STAFF_RETENTION_DELETE_ROWS : REPORT_PAGE_ROWS);
  const empty = { expired: 0, kept: 0, deleted: 0, oldest: null, newest: null };
  if (mode === "off") return { mode, cutoffDay, ...empty, nextCursor: null };
  const run = db.transaction((): StaffRetentionPage => {
    const rows = expiredPage(db, cutoffDay, request.after, limit);
    const evidence = rows.filter((row) => row.type === "staff_evidence");
    let deleted = 0;
    if (mode === "delete") {
      const remove = db.query("DELETE FROM staff_records WHERE rowid = ?");
      for (const row of evidence) {
        deleted += remove.run(row.id).changes;
        request.onDelete(row.event_id);
      }
    }
    const times = evidence.map((row) => row.occurred_at).toSorted();
    const last = rows.at(-1);
    return {
      mode,
      cutoffDay,
      expired: evidence.length,
      kept: rows.length - evidence.length,
      deleted,
      oldest: times[0] ?? null,
      newest: times.at(-1) ?? null,
      nextCursor:
        last === undefined || rows.length < limit
          ? null
          : encodeCursor([last.player_uuid, last.occurred_at, last.id]),
    };
  });
  return run.immediate();
}
