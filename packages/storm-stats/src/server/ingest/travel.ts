import type { Database } from "bun:sqlite";
import type {
  ProtectionDenialsEvent,
  WorldChangeEvent,
} from "@shepherdjerred/storm-stats/shared/travel-contract.ts";
import { toPacificDay } from "@shepherdjerred/storm-stats/server/time.ts";

export function applyWorldChange(db: Database, event: WorldChangeEvent): void {
  db.query(
    `INSERT INTO world_changes (
      event_id, occurred_at, pacific_day, player_uuid, player_name,
      from_world, to_world, cause, route, nether_origin, unexpected, anomaly
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    event.eventId,
    event.occurredAt,
    toPacificDay(event.occurredAt),
    event.playerUuid,
    event.playerName,
    event.fromWorld,
    event.toWorld,
    event.cause,
    event.route,
    event.netherOrigin,
    event.unexpected ? 1 : 0,
    event.anomaly,
  );
}

/** One row per (event, action, reason, land); the window end dates them. */
export function applyProtectionDenials(
  db: Database,
  event: ProtectionDenialsEvent,
): void {
  const insert = db.query(
    `INSERT INTO protection_denials (
      event_id, occurred_at, window_start, pacific_day, action, reason, land, count
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const pacificDay = toPacificDay(event.occurredAt);
  for (const row of event.denials) {
    insert.run(
      event.eventId,
      event.occurredAt,
      event.windowStart,
      pacificDay,
      row.action,
      row.reason,
      row.land,
      row.count,
    );
  }
}
