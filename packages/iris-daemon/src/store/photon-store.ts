import type { Database } from "bun:sqlite";

export type PhotonChannelStateRow = {
  readonly spaceId: string;
  readonly activeSessionId: string;
  readonly linePhone: string;
  readonly updatedAt: string;
};

export class PhotonSqliteStore {
  private readonly db: Database;

  constructor(db: Database) {
    this.db = db;
  }

  initTables(): void {
    this.db.run(`
      CREATE TABLE IF NOT EXISTS photon_seen_messages (
        message_id TEXT PRIMARY KEY,
        space_id TEXT NOT NULL,
        seen_at TEXT NOT NULL
      );
    `);
    this.db.run(`
      CREATE TABLE IF NOT EXISTS photon_channel_state (
        space_id TEXT PRIMARY KEY,
        active_session_id TEXT NOT NULL,
        line_phone TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
  }

  countSeen(): number {
    const row = this.db
      .query<{ count: number }, []>(
        "SELECT COUNT(*) AS count FROM photon_seen_messages",
      )
      .get();
    return row?.count ?? 0;
  }

  hasSeen(messageId: string): boolean {
    const row = this.db
      .query<{ message_id: string }, [string]>(
        "SELECT message_id FROM photon_seen_messages WHERE message_id = ? LIMIT 1",
      )
      .get(messageId);
    return row !== null;
  }

  /** Atomically records `messageId` and returns `true` only if it was new. */
  markSeenIfNew(messageId: string, spaceId: string): boolean {
    const result = this.db
      .query(
        "INSERT OR IGNORE INTO photon_seen_messages (message_id, space_id, seen_at) VALUES (?, ?, ?)",
      )
      .run(messageId, spaceId, new Date().toISOString());
    return result.changes > 0;
  }

  getChannelState(spaceId: string): PhotonChannelStateRow | null {
    const row = this.db
      .query<
        {
          space_id: string;
          active_session_id: string;
          line_phone: string;
          updated_at: string;
        },
        [string]
      >(
        "SELECT space_id, active_session_id, line_phone, updated_at FROM photon_channel_state WHERE space_id = ?",
      )
      .get(spaceId);
    if (row === null) return null;
    return {
      spaceId: row.space_id,
      activeSessionId: row.active_session_id,
      linePhone: row.line_phone,
      updatedAt: row.updated_at,
    };
  }

  setChannelState(input: {
    readonly spaceId: string;
    readonly activeSessionId: string;
    readonly linePhone: string;
  }): void {
    this.db
      .query(
        "INSERT OR REPLACE INTO photon_channel_state (space_id, active_session_id, line_phone, updated_at) VALUES (?, ?, ?, ?)",
      )
      .run(
        input.spaceId,
        input.activeSessionId,
        input.linePhone,
        new Date().toISOString(),
      );
  }

  listLinePhones(): readonly string[] {
    const rows = this.db
      .query<{ line_phone: string }, []>(
        "SELECT DISTINCT line_phone FROM photon_channel_state WHERE line_phone != ''",
      )
      .all();
    return rows.map((row) => row.line_phone);
  }
}
