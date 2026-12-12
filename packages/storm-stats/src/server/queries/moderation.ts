import type { Database } from "bun:sqlite";
import type { z } from "zod";
import {
  StaffRecordSchema,
  type StaffModerationResponse,
} from "@shepherdjerred/storm-stats/shared/staff-contract.ts";
import { StaffModerationEventSchema } from "@shepherdjerred/storm-stats/shared/ingest-events.ts";
import { findPlayerRowByIdOrName } from "./players.ts";

type RecordRow = {
  payload_json: string;
  player_name: string | null;
  chunk_count: number | null;
};

export function queryModeration(
  db: Database,
  idOrName?: string,
): StaffModerationResponse | null {
  const player =
    idOrName === undefined ? null : findPlayerRowByIdOrName(db, idOrName);
  if (idOrName !== undefined && player === null) return null;
  const sql = `SELECT r.payload_json, p.name AS player_name,
    COALESCE((SELECT MAX(chunk_count) FROM staff_evidence_chunks WHERE evidence_id = r.event_id), (SELECT MAX(chunk_count) FROM staff_moderation_chunks WHERE record_id = r.event_id), (length(r.payload_json) + 4095) / 4096) AS chunk_count
    FROM staff_records r LEFT JOIN players p ON p.uuid = r.player_uuid
    ${player === null ? "" : "WHERE r.player_uuid = ?"}
    ORDER BY r.occurred_at DESC, r.event_id DESC LIMIT 200`;
  const rows =
    player === null
      ? db.query<RecordRow, []>(sql).all()
      : db.query<RecordRow, [string]>(sql).all(player.uuid);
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
  const currentStatus = (
    actions: readonly string[],
    active: readonly string[],
  ): boolean | null => {
    if (player === null) return null;
    const recent = db
      .query<{ payload_json: string }, [string, ...string[]]>(
        `SELECT payload_json FROM staff_records WHERE player_uuid = ? AND json_extract(payload_json, '$.type') = 'staff_moderation'
       AND json_extract(payload_json, '$.action') IN (${actions.map(() => "?").join(",")}) ORDER BY occurred_at DESC, event_id DESC LIMIT 1`,
      )
      .get(player.uuid, ...actions);
    if (recent === null) return null;
    const event = StaffModerationEventSchema.parse(
      JSON.parse(recent.payload_json) as unknown,
    );
    return (
      active.includes(event.action) &&
      (event.expiresAt === null || Date.parse(event.expiresAt) > Date.now())
    );
  };
  return {
    player: player === null ? null : { uuid: player.uuid, name: player.name },
    records: rows.map((row) => ({
      event: summarizeRecord(
        StaffRecordSchema.parse(JSON.parse(row.payload_json) as unknown),
      ),
      playerName: row.player_name?.slice(0, 64) ?? null,
      chunkCount: row.chunk_count,
    })),
    brands,
    lifetimeMining,
    mining,
    standing:
      player === null
        ? null
        : {
            banned: currentStatus(["ban", "unban"], ["ban"]),
            muted: currentStatus(
              ["mute", "mute_observed", "mute_removed"],
              ["mute", "mute_observed"],
            ),
          },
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
  const row = db
    .query<{ data: string; chunk_count: number }, [string, number]>(
      `SELECT c.data, c.chunk_count FROM staff_evidence_chunks c
     JOIN staff_records r ON r.event_id = c.evidence_id
     WHERE c.evidence_id = ?1 AND c.chunk_index = ?2
     UNION ALL
     SELECT c.data, c.chunk_count FROM staff_moderation_chunks c
     JOIN staff_records r ON r.event_id = c.record_id
     WHERE c.record_id = ?1 AND c.chunk_index = ?2`,
    )
    .get(evidenceId, chunkIndex);
  if (row === null) return queryInlineEvidenceChunk(db, evidenceId, chunkIndex);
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

function queryInlineEvidenceChunk(
  db: Database,
  evidenceId: string,
  chunkIndex: number,
) {
  const row = db
    .query<{ text: string; count: number }, [number, string]>(
      "SELECT substr(payload_json, ?, 4096) AS text, (length(payload_json) + 4095) / 4096 AS count FROM staff_records WHERE event_id = ?",
    )
    .get(chunkIndex * 4096 + 1, evidenceId);
  return row === null || chunkIndex >= row.count
    ? null
    : { index: chunkIndex, count: row.count, text: row.text };
}

function precedingBytes(
  db: Database,
  evidenceId: string,
  chunkIndex: number,
  bytes: Buffer,
): Buffer {
  if (chunkIndex > 0 && bytes.length > 0 && ((bytes[0] ?? 0) & 0xc0) === 0x80) {
    const previous = db
      .query<
        { data: string },
        [string, number]
      >(`SELECT data FROM staff_evidence_chunks WHERE evidence_id = ?1 AND chunk_index = ?2
      UNION ALL SELECT data FROM staff_moderation_chunks WHERE record_id = ?1 AND chunk_index = ?2`)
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
