import type { Database } from "bun:sqlite";
import { z } from "zod";
import {
  StaffRecordSchema,
  type StaffModerationResponse,
} from "@shepherdjerred/storm-stats/shared/staff-contract.ts";
import { MODERATION_LIST_LIMIT } from "@shepherdjerred/storm-stats/shared/staff-retention.ts";
import { StaffStandingEventSchema } from "@shepherdjerred/storm-stats/shared/ingest-events.ts";
import {
  listNewestStaffRecords,
  readStaffRecordPart,
} from "@shepherdjerred/storm-stats/server/staff-records/records.ts";
import { findPlayerRowByIdOrName } from "./players.ts";

/** `sql` yields `id` and `value`, and holds `(?)` where the ids go. */
function lookup<T>(
  db: Database,
  sql: string,
  ids: readonly string[],
  value: z.ZodType<T>,
): ReadonlyMap<string, T> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const marks = unique.map(() => "?").join(", ");
  return new Map(
    db
      .query<{ id: string; value: unknown }, string[]>(
        sql.replace("(?)", `(${marks})`),
      )
      .all(...unique)
      .map((row) => [row.id, value.parse(row.value)]),
  );
}

export function queryModeration(
  db: Database,
  idOrName?: string,
): StaffModerationResponse | null {
  const player =
    idOrName === undefined ? null : findPlayerRowByIdOrName(db, idOrName);
  if (idOrName !== undefined && player === null) return null;
  const rows = listNewestStaffRecords(
    db,
    player?.uuid ?? null,
    MODERATION_LIST_LIMIT,
  );
  const names = lookup(
    db,
    "SELECT uuid AS id, name AS value FROM players WHERE uuid IN (?)",
    rows.map((row) => row.player_uuid),
    z.string(),
  );
  const eventIds = rows.map((row) => row.event_id);
  const evidenceChunks = lookup(
    db,
    "SELECT evidence_id AS id, MAX(chunk_count) AS value FROM staff_evidence_chunks WHERE evidence_id IN (?) GROUP BY evidence_id",
    eventIds,
    z.number(),
  );
  const moderationChunks = lookup(
    db,
    "SELECT record_id AS id, MAX(chunk_count) AS value FROM staff_moderation_chunks WHERE record_id IN (?) GROUP BY record_id",
    eventIds,
    z.number(),
  );
  const brands =
    player === null
      ? []
      : db
          .query<
            { brand: string; version: string; platform: string },
            [string]
          >(
            `SELECT DISTINCT client_brand AS brand, client_version AS version, platform
     FROM sessions WHERE player_uuid = ? AND client_brand IS NOT NULL ORDER BY started_at DESC LIMIT 20`,
          )
          .all(player.uuid);
  const lifetimeMining =
    player === null
      ? null
      : db
          .query<{ blocksMined: number; oresMined: number }, [string]>(
            "SELECT blocks_mined AS blocksMined, ores_mined AS oresMined FROM player_vanilla_stats WHERE player_uuid = ?",
          )
          .get(player.uuid);
  const mining =
    player === null
      ? null
      : db
          .query<
            {
              diamondOre: number;
              otherBlocks: number;
              activeMs: number;
              placedOreExcluded: number;
              samples: number;
            },
            [string]
          >(
            `SELECT COALESCE(SUM(diamond_ore), 0) AS diamondOre, COALESCE(SUM(other_blocks), 0) AS otherBlocks,
      COALESCE(SUM(active_ms), 0) AS activeMs, COALESCE(SUM(placed_ore_excluded), 0) AS placedOreExcluded,
      COUNT(*) AS samples FROM staff_mining WHERE player_uuid = ? AND julianday(occurred_at) >= julianday('now', '-7 days') AND julianday(occurred_at) <= julianday('now')`,
          )
          .get(player.uuid);
  return {
    player: player === null ? null : { uuid: player.uuid, name: player.name },
    records: rows.map((row) => ({
      event: summarizeRecord(
        StaffRecordSchema.parse(JSON.parse(row.payload_json) as unknown),
      ),
      playerName: names.get(row.player_uuid)?.slice(0, 64) ?? null,
      chunkCount:
        evidenceChunks.get(row.event_id) ??
        moderationChunks.get(row.event_id) ??
        row.part_count,
    })),
    brands,
    lifetimeMining,
    mining,
    standing: player === null ? null : queryStanding(db, player.uuid),
  };
}

function queryStanding(db: Database, playerUuid: string) {
  const row = db
    .query<{ payload_json: string }, [string]>(
      "SELECT payload_json FROM staff_standing WHERE player_uuid = ?",
    )
    .get(playerUuid);
  if (row === null) return { banned: null, muted: null, capturedAt: null };
  const event = StaffStandingEventSchema.parse(
    JSON.parse(row.payload_json) as unknown,
  );
  const now = Date.now();
  const age = now - Date.parse(event.occurredAt);
  const fresh = age >= 0 && age <= 30 * 60 * 1000;
  const status = (
    value: boolean | null,
    expiry: string | null,
  ): boolean | null =>
    fresh
      ? value === true && expiry !== null && Date.parse(expiry) <= now
        ? false
        : value
      : null;
  return {
    banned: status(event.banned, event.banExpiresAt),
    muted: status(event.muted, event.muteExpiresAt),
    capturedAt: event.occurredAt,
  };
}

function summarizeRecord(
  event: z.infer<typeof StaffRecordSchema>,
): z.infer<typeof StaffRecordSchema> {
  if (event.type === "staff_evidence")
    return {
      ...event,
      surface: event.surface.slice(0, 128),
      audience: event.audience.slice(0, 128),
      text: event.text.slice(0, 256),
      outcome: event.outcome.slice(0, 128),
      details: event.details.slice(0, 256),
      objectRef: event.objectRef.slice(0, 128),
    };
  return {
    ...event,
    action: event.action.slice(0, 128),
    actorName: event.actorName.slice(0, 128),
    reason: event.reason.slice(0, 256),
  };
}

export function queryEvidenceChunk(
  db: Database,
  evidenceId: string,
  chunkIndex: number,
) {
  // A summary row is written only after all chunks have arrived.
  const inline = readStaffRecordPart(db, evidenceId, chunkIndex);
  if (inline === null) return null;
  const row = db
    .query<{ data: string; chunk_count: number }, [string, number]>(
      `SELECT data, chunk_count FROM staff_evidence_chunks
     WHERE evidence_id = ?1 AND chunk_index = ?2
     UNION ALL
     SELECT data, chunk_count FROM staff_moderation_chunks
     WHERE record_id = ?1 AND chunk_index = ?2`,
    )
    .get(evidenceId, chunkIndex);
  if (row === null) {
    return chunkIndex >= inline.count ? null : { index: chunkIndex, ...inline };
  }
  const bytes = Buffer.from(row.data, "base64");
  const prefix = precedingBytes(db, evidenceId, chunkIndex, bytes);
  const end = completeUtf8End(bytes, chunkIndex + 1 < row.chunk_count);
  return {
    index: chunkIndex,
    count: row.chunk_count,
    text: new TextDecoder("utf-8", { fatal: true }).decode(
      Buffer.concat([prefix, bytes.subarray(0, end)]),
    ),
  };
}

/**
 * Whether a record that is no longer stored was safety evidence from before the
 * retention cutoff. Ingest's ledger still knows its date, except for a record
 * that arrived in chunks: the ledger lists its chunks, not the record.
 */
export function isExpiredEvidence(
  db: Database,
  evidenceId: string,
  cutoffDay: string,
): boolean {
  if (readStaffRecordPart(db, evidenceId, 0) !== null) return false;
  const ledger = db
    .query<{ occurred_at: string }, [string]>(
      "SELECT occurred_at FROM processed_events WHERE event_id = ? AND event_type = 'staff_evidence'",
    )
    .get(evidenceId);
  return ledger !== null && ledger.occurred_at < cutoffDay;
}

function precedingBytes(
  db: Database,
  evidenceId: string,
  chunkIndex: number,
  bytes: Buffer,
): Buffer {
  if (chunkIndex > 0 && bytes.length > 0 && ((bytes[0] ?? 0) & 0xc0) === 0x80) {
    const previous = db
      .query<{ data: string }, [string, number]>(
        `SELECT data FROM staff_evidence_chunks WHERE evidence_id = ?1 AND chunk_index = ?2
      UNION ALL SELECT data FROM staff_moderation_chunks WHERE record_id = ?1 AND chunk_index = ?2`,
      )
      .get(evidenceId, chunkIndex - 1);
    if (previous === null) throw new Error("Missing previous evidence chunk");
    const prior = Buffer.from(previous.data, "base64");
    let start = prior.length - 1;
    while (start > 0 && ((prior[start] ?? 0) & 0xc0) === 0x80) start -= 1;
    return prior.subarray(start);
  }
  return Buffer.alloc(0);
}

function completeUtf8End(bytes: Buffer, hasNext: boolean): number {
  let end = bytes.length;
  if (!hasNext || end === 0) return end;
  let start = end - 1;
  while (start > 0 && ((bytes[start] ?? 0) & 0xc0) === 0x80) start -= 1;
  const first = bytes[start] ?? 0;
  const length = first >= 0xf0 ? 4 : first >= 0xe0 ? 3 : first >= 0xc0 ? 2 : 1;
  if (end - start < length) end = start;
  return end;
}
