import type { Database } from "bun:sqlite";

export type PushSubscriptionRecord = {
  readonly endpoint: string;
  readonly p256dh: string;
  readonly auth: string;
  readonly label: string;
  readonly createdAt: string;
  readonly lastSuccessAt: string | null;
};

type PushSubscriptionRow = {
  readonly endpoint: string;
  readonly p256dh: string;
  readonly auth: string;
  readonly label: string;
  readonly created_at: string;
  readonly last_success_at: string | null;
};

function mapSubscriptionRow(row: PushSubscriptionRow): PushSubscriptionRecord {
  return {
    endpoint: row.endpoint,
    p256dh: row.p256dh,
    auth: row.auth,
    label: row.label,
    createdAt: row.created_at,
    lastSuccessAt: row.last_success_at,
  };
}

export class PushSqliteStore {
  private readonly db: Database;

  constructor(db: Database) {
    this.db = db;
  }

  initTables(): void {
    this.db.run(`
      CREATE TABLE IF NOT EXISTS push_subscriptions (
        endpoint TEXT PRIMARY KEY,
        p256dh TEXT NOT NULL,
        auth TEXT NOT NULL,
        label TEXT NOT NULL,
        created_at TEXT NOT NULL,
        last_success_at TEXT
      );
    `);
  }

  upsert(input: {
    readonly endpoint: string;
    readonly p256dh: string;
    readonly auth: string;
    readonly label: string;
  }): PushSubscriptionRecord {
    const now = new Date().toISOString();
    const row = this.db
      .query<PushSubscriptionRow, [string, string, string, string, string]>(
        `INSERT INTO push_subscriptions (endpoint, p256dh, auth, label, created_at, last_success_at)
         VALUES (?, ?, ?, ?, ?, NULL)
         ON CONFLICT(endpoint) DO UPDATE SET
           p256dh = excluded.p256dh,
           auth = excluded.auth,
           label = excluded.label
         RETURNING endpoint, p256dh, auth, label, created_at, last_success_at`,
      )
      .get(input.endpoint, input.p256dh, input.auth, input.label, now);
    if (row === null) {
      throw new Error("Failed to upsert push subscription");
    }
    return mapSubscriptionRow(row);
  }

  remove(endpoint: string): boolean {
    const result = this.db
      .query("DELETE FROM push_subscriptions WHERE endpoint = ?")
      .run(endpoint);
    return result.changes > 0;
  }

  list(): PushSubscriptionRecord[] {
    const rows = this.db
      .query<PushSubscriptionRow, []>(
        "SELECT endpoint, p256dh, auth, label, created_at, last_success_at FROM push_subscriptions ORDER BY created_at DESC",
      )
      .all();
    return rows.map((row) => mapSubscriptionRow(row));
  }

  markSuccess(endpoint: string, iso: string): void {
    this.db
      .query(
        "UPDATE push_subscriptions SET last_success_at = ? WHERE endpoint = ?",
      )
      .run(iso, endpoint);
  }
}
