import type { Database } from "bun:sqlite";

/**
 * World travel and protection refusal telemetry. `CREATE ... IF NOT EXISTS`
 * adds both tables to existing databases on the next start. Each applier runs
 * once per event id (the `processed_events` ledger), and the primary keys
 * repeat that guarantee so a replayed batch can never double count.
 */
export function initializeTravelSchema(db: Database): void {
  db.run(`CREATE TABLE IF NOT EXISTS world_changes (
    event_id TEXT PRIMARY KEY,
    occurred_at TEXT NOT NULL,
    pacific_day TEXT NOT NULL,
    player_uuid TEXT NOT NULL,
    player_name TEXT NOT NULL,
    from_world TEXT NOT NULL,
    to_world TEXT NOT NULL,
    cause TEXT NOT NULL,
    route TEXT,
    nether_origin TEXT,
    unexpected INTEGER NOT NULL CHECK (unexpected IN (0, 1)),
    anomaly TEXT,
    CHECK ((unexpected = 1) = (anomaly IS NOT NULL))
  );
  CREATE INDEX IF NOT EXISTS idx_world_changes_occurred
    ON world_changes(occurred_at);
  CREATE INDEX IF NOT EXISTS idx_world_changes_unexpected
    ON world_changes(unexpected, occurred_at);
  CREATE TABLE IF NOT EXISTS protection_denials (
    event_id TEXT NOT NULL,
    occurred_at TEXT NOT NULL,
    window_start TEXT NOT NULL,
    pacific_day TEXT NOT NULL,
    action TEXT NOT NULL,
    reason TEXT NOT NULL,
    land TEXT NOT NULL,
    count INTEGER NOT NULL CHECK (count > 0),
    PRIMARY KEY (event_id, action, reason, land)
  );
  CREATE INDEX IF NOT EXISTS idx_protection_denials_occurred
    ON protection_denials(occurred_at);`);
}

export type WorldChangeRow = {
  readonly event_id: string;
  readonly occurred_at: string;
  readonly pacific_day: string;
  readonly player_uuid: string;
  readonly player_name: string;
  readonly from_world: string;
  readonly to_world: string;
  readonly cause: string;
  readonly route: string | null;
  readonly nether_origin: string | null;
  readonly unexpected: number;
  readonly anomaly: string | null;
};
