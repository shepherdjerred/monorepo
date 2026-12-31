import type { Database } from "bun:sqlite";
import type { GameCountersEvent } from "@shepherdjerred/storm-stats/shared/ingest-game-counters.ts";
import { toPacificDay } from "@shepherdjerred/storm-stats/server/time.ts";
import { observe } from "./insights.ts";

/**
 * Adds an event's counts to their hour. The `processed_events` ledger calls
 * this once per event id, in the same transaction, so a resent batch never
 * counts twice.
 */
export function applyGameCounters(
  db: Database,
  event: GameCountersEvent,
): void {
  const add = db.query(
    `INSERT INTO game_counters (
      counter, subkey, world, bucket_start, pacific_day, count
    ) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(counter, subkey, world, bucket_start)
    DO UPDATE SET count = count + excluded.count`,
  );
  const pacificDay = toPacificDay(event.bucketStart);
  for (const row of event.counts) {
    add.run(
      row.key,
      row.subkey,
      row.world,
      event.bucketStart,
      pacificDay,
      row.count,
    );
  }
  for (const { key, since } of event.tracked) {
    observe(db, `counter:${key}`, since, event.occurredAt);
  }
}
