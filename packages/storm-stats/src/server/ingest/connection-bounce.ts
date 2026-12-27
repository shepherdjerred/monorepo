import type { Database } from "bun:sqlite";
import type { IngestEvent } from "@shepherdjerred/storm-stats/shared/ingest-events.ts";

export function applyConnectionBounce(
  db: Database,
  event: Extract<IngestEvent, { type: "connection_bounce" }>,
  touched: Set<string>,
): void {
  db.query(
    `INSERT INTO connection_bounces (
      event_id, occurred_at, player_uuid, player_name, category, reason, join_address,
      kick_cause, context_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    event.eventId,
    event.occurredAt,
    event.playerUuid,
    event.playerName,
    event.category,
    event.reason,
    event.joinAddress,
    event.kickCause ?? null,
    event.context == null ? null : JSON.stringify(event.context),
  );

  if (event.playerUuid !== null) {
    const updated = db
      .query(
        `UPDATE players
         SET bounces_count = bounces_count + 1,
             last_join_address = COALESCE(last_join_address, ?)
         WHERE uuid = ?`,
      )
      .run(event.joinAddress, event.playerUuid);
    if (updated.changes > 0) {
      touched.add(event.playerUuid);
    }
  }
}
