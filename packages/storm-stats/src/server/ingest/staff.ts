import type { Database } from "bun:sqlite";
import type { z } from "zod";
import {
  StaffEvidenceEventSchema,
  StaffModerationEventSchema,
} from "@shepherdjerred/storm-stats/shared/ingest-events.ts";
import type {
  StaffModerationResetEventSchema,
  StaffSafetyResetEventSchema,
  StaffMiningEventSchema,
  StaffMiningResetEventSchema,
  StaffEvidenceChunkEventSchema,
  StaffModerationChunkEventSchema,
  StaffStandingEventSchema,
  StaffStandingResetEventSchema,
} from "@shepherdjerred/storm-stats/shared/ingest-events.ts";

type StaffEvent = z.infer<
  | typeof StaffEvidenceEventSchema
  | typeof StaffModerationEventSchema
  | typeof StaffModerationResetEventSchema
  | typeof StaffSafetyResetEventSchema
  | typeof StaffMiningEventSchema
  | typeof StaffMiningResetEventSchema
  | typeof StaffEvidenceChunkEventSchema
  | typeof StaffModerationChunkEventSchema
  | typeof StaffStandingEventSchema
  | typeof StaffStandingResetEventSchema
>;

function wasReset(
  db: Database,
  player: string,
  sourceSequence: number,
): boolean {
  const reset = db
    .query<{ source_sequence: number }, [string]>(
      "SELECT source_sequence FROM staff_safety_resets WHERE player_uuid = ?",
    )
    .get(player);
  return reset !== null && sourceSequence <= reset.source_sequence;
}

function moderationWasReset(
  db: Database,
  event: Pick<
    z.infer<typeof StaffModerationEventSchema>,
    "playerUuid" | "source" | "actorUuid" | "sourceSequence"
  >,
): boolean {
  const reset = db
    .query<
      { found: number },
      [string, string, string | null, string, string | null, number]
    >(
      `SELECT 1 AS found FROM staff_moderation_resets WHERE source = ?
     AND (player_uuid = ? OR (? IS NOT NULL AND ? = 'essentials' AND player_uuid = ?))
     AND source_sequence >= ? LIMIT 1`,
    )
    .get(
      event.source,
      event.playerUuid,
      event.actorUuid,
      event.source,
      event.actorUuid,
      event.sourceSequence,
    );
  return reset !== null;
}

function applyModerationChunk(
  db: Database,
  event: z.infer<typeof StaffModerationChunkEventSchema>,
): void {
  if (event.chunkIndex >= event.chunkCount)
    throw new Error("Invalid moderation chunk index");
  if (moderationWasReset(db, event)) return;
  const first = db
    .query<
      {
        player_uuid: string;
        occurred_at: string;
        source_sequence: number;
        source: string;
        actor_uuid: string | null;
        actor_name: string;
        action: string;
        expires_at: string | null;
        chunk_count: number;
      },
      [string]
    >(
      "SELECT player_uuid, occurred_at, source_sequence, source, actor_uuid, actor_name, action, expires_at, chunk_count FROM staff_moderation_chunks WHERE record_id = ? LIMIT 1",
    )
    .get(event.recordId);
  if (
    first !== null &&
    (first.player_uuid !== event.playerUuid ||
      first.occurred_at !== event.occurredAt ||
      first.source_sequence !== event.sourceSequence ||
      first.source !== event.source ||
      first.actor_uuid !== event.actorUuid ||
      first.actor_name !== event.actorName ||
      first.action !== event.action ||
      first.expires_at !== event.expiresAt ||
      first.chunk_count !== event.chunkCount)
  )
    throw new Error("Inconsistent moderation chunks");
  db.query(`INSERT INTO staff_moderation_chunks (record_id, player_uuid, occurred_at, source_sequence, source, actor_uuid, actor_name, action, expires_at, chunk_index, chunk_count, data)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    event.recordId,
    event.playerUuid,
    event.occurredAt,
    event.sourceSequence,
    event.source,
    event.actorUuid,
    event.actorName,
    event.action,
    event.expiresAt,
    event.chunkIndex,
    event.chunkCount,
    event.data,
  );
  const count = db
    .query<{ count: number }, [string]>(
      "SELECT COUNT(*) AS count FROM staff_moderation_chunks WHERE record_id = ?",
    )
    .get(event.recordId)?.count;
  if (count !== event.chunkCount) return;
  applyStaffEvent(
    db,
    StaffModerationEventSchema.parse({
      type: "staff_moderation",
      eventId: event.recordId,
      occurredAt: event.occurredAt,
      sourceSequence: event.sourceSequence,
      playerUuid: event.playerUuid,
      source: event.source,
      actorUuid: event.actorUuid,
      actorName: event.actorName,
      action: event.action,
      expiresAt: event.expiresAt,
      reason: "This record is available in parts.",
    }),
  );
}

function applyChunk(
  db: Database,
  event: z.infer<typeof StaffEvidenceChunkEventSchema>,
): void {
  if (event.chunkIndex >= event.chunkCount)
    throw new Error("Invalid evidence chunk index");
  if (wasReset(db, event.playerUuid, event.sourceSequence)) return;
  const first = db
    .query<
      {
        player_uuid: string;
        occurred_at: string;
        source_sequence: number;
        chunk_count: number;
      },
      [string]
    >(
      "SELECT player_uuid, occurred_at, source_sequence, chunk_count FROM staff_evidence_chunks WHERE evidence_id = ? LIMIT 1",
    )
    .get(event.evidenceId);
  if (
    first !== null &&
    (first.player_uuid !== event.playerUuid ||
      first.occurred_at !== event.occurredAt ||
      first.source_sequence !== event.sourceSequence ||
      first.chunk_count !== event.chunkCount)
  )
    throw new Error("Inconsistent evidence chunks");
  db.query(
    "INSERT INTO staff_evidence_chunks (evidence_id, player_uuid, occurred_at, source_sequence, chunk_index, chunk_count, data) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run(
    event.evidenceId,
    event.playerUuid,
    event.occurredAt,
    event.sourceSequence,
    event.chunkIndex,
    event.chunkCount,
    event.data,
  );
  const count = db
    .query<{ count: number }, [string]>(
      "SELECT COUNT(*) AS count FROM staff_evidence_chunks WHERE evidence_id = ?",
    )
    .get(event.evidenceId)?.count;
  if (count !== event.chunkCount) return;
  // Keep the original bytes in bounded pieces. Do not parse or assemble an
  // unbounded source record in memory; staff fetch each part on demand.
  const summary = StaffEvidenceEventSchema.parse({
    type: "staff_evidence",
    eventId: event.evidenceId,
    occurredAt: event.occurredAt,
    sourceSequence: event.sourceSequence,
    playerUuid: event.playerUuid,
    playerName: "Unknown",
    source: "safety",
    surface: "archived evidence",
    audience: "staff",
    text: "This evidence is available in parts.",
    outcome: "recorded",
    details: "",
    objectRef: event.evidenceId,
  });
  applyStaffEvent(db, summary);
}

function applyMiningEvent(
  db: Database,
  event: z.infer<
    typeof StaffMiningEventSchema | typeof StaffMiningResetEventSchema
  >,
): void {
  if (event.type === "staff_mining_reset") {
    db.query(`INSERT INTO staff_mining_resets (player_uuid, source_sequence) VALUES (?, ?)
      ON CONFLICT(player_uuid) DO UPDATE SET source_sequence = MAX(source_sequence, excluded.source_sequence)`).run(
      event.playerUuid,
      event.sourceSequence,
    );
    db.query(
      "DELETE FROM staff_mining WHERE player_uuid = ? AND source_sequence <= ?",
    ).run(event.playerUuid, event.sourceSequence);
  } else {
    const reset = db
      .query<{ source_sequence: number }, [string]>(
        "SELECT source_sequence FROM staff_mining_resets WHERE player_uuid = ?",
      )
      .get(event.playerUuid);
    if (reset !== null && event.sourceSequence <= reset.source_sequence) return;
    db.query(`INSERT INTO staff_mining (event_id, player_uuid, occurred_at, source_sequence, world, window_start, diamond_ore, other_blocks, active_ms, placed_ore_excluded)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      event.eventId,
      event.playerUuid,
      event.occurredAt,
      event.sourceSequence,
      event.world,
      event.windowStart,
      event.diamondOre,
      event.otherBlocks,
      event.activeMs,
      event.placedOreExcluded,
    );
  }
}

function applyModerationReset(
  db: Database,
  event: z.infer<typeof StaffModerationResetEventSchema>,
): void {
  db.query(`INSERT INTO staff_moderation_resets (player_uuid, source, source_sequence) VALUES (?, ?, ?)
      ON CONFLICT(player_uuid, source) DO UPDATE SET source_sequence = MAX(source_sequence, excluded.source_sequence)`).run(
    event.playerUuid,
    event.source,
    event.sourceSequence,
  );
  db.query(`DELETE FROM staff_records WHERE json_extract(payload_json, '$.type') = 'staff_moderation'
      AND json_extract(payload_json, '$.source') = ? AND (player_uuid = ? OR (? = 'essentials' AND json_extract(payload_json, '$.actorUuid') = ?))
      AND json_extract(payload_json, '$.sourceSequence') <= ?`).run(
    event.source,
    event.playerUuid,
    event.source,
    event.playerUuid,
    event.sourceSequence,
  );
  db.query(
    `DELETE FROM staff_moderation_chunks WHERE source = ? AND (player_uuid = ? OR (? = 'essentials' AND actor_uuid = ?)) AND source_sequence <= ?`,
  ).run(
    event.source,
    event.playerUuid,
    event.source,
    event.playerUuid,
    event.sourceSequence,
  );
}

function applySafetyReset(
  db: Database,
  event: z.infer<typeof StaffSafetyResetEventSchema>,
): void {
  db.query(`INSERT INTO staff_safety_resets (player_uuid, source_sequence) VALUES (?, ?)
      ON CONFLICT(player_uuid) DO UPDATE SET source_sequence = MAX(source_sequence, excluded.source_sequence)`).run(
    event.playerUuid,
    event.sourceSequence,
  );
  db.query(`DELETE FROM staff_records WHERE player_uuid = ? AND json_extract(payload_json, '$.type') = 'staff_evidence'
      AND json_extract(payload_json, '$.sourceSequence') <= ?`).run(
    event.playerUuid,
    event.sourceSequence,
  );
  db.query(
    "DELETE FROM staff_evidence_chunks WHERE player_uuid = ? AND source_sequence <= ?",
  ).run(event.playerUuid, event.sourceSequence);
}

function applyStandingEvent(
  db: Database,
  event: Extract<
    StaffEvent,
    { type: "staff_standing" | "staff_standing_reset" }
  >,
): void {
  if (event.type === "staff_standing_reset") {
    db.query(`INSERT INTO staff_standing_watermark (id, source_sequence) VALUES (1, ?)
      ON CONFLICT(id) DO UPDATE SET source_sequence = MAX(source_sequence, excluded.source_sequence)`).run(
      event.sourceSequence,
    );
    db.query("DELETE FROM staff_standing WHERE source_sequence <= ?").run(
      event.sourceSequence,
    );
  } else {
    const watermark = db
      .query<{ source_sequence: number }, []>(
        "SELECT source_sequence FROM staff_standing_watermark WHERE id = 1",
      )
      .get();
    if (watermark !== null && event.sourceSequence <= watermark.source_sequence)
      return;
    db.query(`INSERT INTO staff_standing (player_uuid, source_sequence, occurred_at, payload_json)
      VALUES (?, ?, ?, ?) ON CONFLICT(player_uuid) DO UPDATE SET
      source_sequence = excluded.source_sequence, occurred_at = excluded.occurred_at,
      payload_json = excluded.payload_json WHERE excluded.source_sequence > staff_standing.source_sequence`).run(
      event.playerUuid,
      event.sourceSequence,
      event.occurredAt,
      JSON.stringify(event),
    );
  }
}

export function applyStaffEvent(db: Database, event: StaffEvent): void {
  switch (event.type) {
    case "staff_standing":
    case "staff_standing_reset":
      applyStandingEvent(db, event);
      break;
    case "staff_evidence_chunk":
      applyChunk(db, event);
      break;
    case "staff_moderation_chunk":
      applyModerationChunk(db, event);
      break;
    case "staff_mining":
    case "staff_mining_reset":
      applyMiningEvent(db, event);
      break;
    case "staff_moderation_reset":
      applyModerationReset(db, event);
      break;
    case "staff_safety_reset":
      applySafetyReset(db, event);
      break;
    case "staff_evidence":
    case "staff_moderation": {
      if (
        event.type === "staff_evidence" &&
        wasReset(db, event.playerUuid, event.sourceSequence)
      )
        return;
      if (event.type === "staff_moderation" && moderationWasReset(db, event))
        return;
      db.query(
        "INSERT INTO staff_records (event_id, player_uuid, occurred_at, payload_json) VALUES (?, ?, ?, ?)",
      ).run(
        event.eventId,
        event.playerUuid,
        event.occurredAt,
        JSON.stringify(event),
      );
      break;
    }
  }
}
