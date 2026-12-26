import { Database } from "bun:sqlite";
import { z } from "zod";
import {
  Acknowledgement,
  Change,
  PlayerId,
  SettingValue,
  Snapshot,
  type NewChange,
} from "#account/contract.ts";
import { accepts, webSettings } from "./catalog.ts";
import { SESSION_TTL_SECONDS, sessionHash } from "./auth.ts";

const ChangeState = z.strictObject({
  id: z.uuid(),
  key: z.string(),
  value: z.string(),
  ack: z.string().nullable(),
});

export class AccountStore {
  readonly #db: Database;

  constructor(path: string) {
    this.#db = new Database(path, { strict: true, create: true });
    this.#db.run(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS login_nonces (nonce TEXT PRIMARY KEY, expires_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, player_id TEXT NOT NULL, expires_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS snapshots (player_id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS changes (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        player_id TEXT NOT NULL,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        ack TEXT
      );
      CREATE INDEX IF NOT EXISTS change_history ON changes(player_id, key, seq);
      CREATE INDEX IF NOT EXISTS pending_changes ON changes(player_id, key, seq) WHERE ack IS NULL;
      CREATE INDEX IF NOT EXISTS nonce_expiry ON login_nonces(expires_at);
      CREATE INDEX IF NOT EXISTS session_expiry ON sessions(expires_at);
    `);
  }

  close(): void {
    this.#db.close();
  }

  consume(
    login: { nonce: string; playerId: string; expiresAt: number },
    token: string,
    now: number,
  ): boolean {
    return this.#db
      .transaction(() => {
        this.#db.run("DELETE FROM login_nonces WHERE expires_at <= ?", [now]);
        this.#db.run("DELETE FROM sessions WHERE expires_at <= ?", [now]);
        const inserted = this.#db.run(
          "INSERT OR IGNORE INTO login_nonces (nonce, expires_at) VALUES (?, ?)",
          [login.nonce, login.expiresAt],
        );
        if (inserted.changes === 0) return false;
        this.#db.run(
          "INSERT INTO sessions (token_hash, player_id, expires_at) VALUES (?, ?, ?)",
          [sessionHash(token), login.playerId, now + SESSION_TTL_SECONDS],
        );
        return true;
      })
      .immediate();
  }

  playerForSession(token: string | undefined, now: number): string | null {
    if (token === undefined || !/^[\w-]{43}$/u.test(token)) return null;
    const result = this.#db
      .query(
        "SELECT player_id FROM sessions WHERE token_hash = ? AND expires_at > ?",
      )
      .get(sessionHash(token), now);
    return result === null
      ? null
      : z.object({ player_id: PlayerId }).parse(result).player_id;
  }

  signOut(token: string): void {
    this.#db.run("DELETE FROM sessions WHERE token_hash = ?", [
      sessionHash(token),
    ]);
  }

  snapshot(playerId: string): Snapshot | null {
    const row = this.#db
      .query("SELECT data FROM snapshots WHERE player_id = ?")
      .get(playerId);
    if (row === null) return null;
    return Snapshot.parse(
      JSON.parse(z.object({ data: z.string() }).parse(row).data),
    );
  }

  replaceSnapshot(playerId: string, snapshot: Snapshot): void {
    this.#db.run(
      "INSERT INTO snapshots (player_id, data) VALUES (?, ?) ON CONFLICT(player_id) DO UPDATE SET data = excluded.data",
      [playerId, JSON.stringify(snapshot)],
    );
  }

  latest(playerId: string) {
    const rows = this.#db
      .query(`
      SELECT id, key, value, ack FROM changes
      WHERE seq IN (SELECT max(seq) FROM changes WHERE player_id = ? GROUP BY key)
    `)
      .all(playerId);
    return Object.fromEntries(
      rows.map((raw) => {
        const row = ChangeState.parse(raw);
        return [
          row.key,
          {
            id: row.id,
            value: SettingValue.parse(JSON.parse(row.value)),
            result:
              row.ack === null
                ? null
                : Acknowledgement.parse(JSON.parse(row.ack)),
          },
        ];
      }),
    );
  }

  enqueue(playerId: string, change: NewChange): string | null {
    return this.#db
      .transaction(() => {
        if (
          this.snapshot(playerId)?.settings[change.key]?.status !== "available"
        )
          return null;
        const value = JSON.stringify(change.value);
        const existing = this.#db
          .query(`
        SELECT id, key, value, ack FROM changes WHERE player_id = ? AND key = ? ORDER BY seq DESC LIMIT 1
      `)
          .get(playerId, change.key);
        if (existing !== null) {
          const last = ChangeState.parse(existing);
          if (last.ack === null && last.value === value) return last.id;
        }
        const id = crypto.randomUUID();
        this.#db.run(
          "INSERT INTO changes (id, player_id, key, value) VALUES (?, ?, ?, ?)",
          [id, playerId, change.key, value],
        );
        return id;
      })
      .immediate();
  }

  changeSequence(id: string): number | null {
    const row = this.#db.query("SELECT seq FROM changes WHERE id = ?").get(id);
    return row === null
      ? null
      : z.object({ seq: z.int().positive() }).parse(row).seq;
  }

  pending(afterSequence = 0): Change[] {
    const rows = this.#db
      .query(`
      SELECT id, player_id AS playerId, key, value FROM changes
      WHERE seq > ?
        AND seq IN (SELECT min(seq) FROM changes WHERE ack IS NULL GROUP BY player_id, key)
      ORDER BY seq LIMIT 50
    `)
      .all(afterSequence);
    return rows.map((raw) => {
      const row = z
        .object({
          id: z.uuid(),
          playerId: PlayerId,
          key: z.string(),
          value: z.string(),
        })
        .parse(raw);
      const value: unknown = JSON.parse(row.value);
      return Change.parse({ ...row, value });
    });
  }

  acknowledge(
    id: string,
    ack: Acknowledgement,
  ): "ok" | "missing" | "conflict" | "invalid" {
    return this.#db
      .transaction(() => {
        const raw = this.#db
          .query("SELECT key, player_id, ack FROM changes WHERE id = ?")
          .get(id);
        if (raw === null) return "missing";
        const row = z
          .object({
            key: z.string(),
            player_id: PlayerId,
            ack: z.string().nullable(),
          })
          .parse(raw);
        const result = JSON.stringify(ack);
        if (row.ack !== null) return row.ack === result ? "ok" : "conflict";
        if (ack.status === "applied") {
          const definition = webSettings.get(row.key);
          if (definition === undefined || !accepts(definition, ack.value))
            return "invalid";
          this.#updateAppliedValue(row.player_id, row.key, ack.value);
        }
        this.#db.run("UPDATE changes SET ack = ? WHERE id = ?", [result, id]);
        return "ok";
      })
      .immediate();
  }

  #updateAppliedValue(
    playerId: string,
    key: string,
    value: SettingValue,
  ): void {
    const snapshot = this.snapshot(playerId);
    if (snapshot?.settings[key]?.status !== "available") return;
    this.replaceSnapshot(playerId, {
      ...snapshot,
      settings: { ...snapshot.settings, [key]: { status: "available", value } },
    });
  }
}
