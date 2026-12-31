import { Database } from "bun:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { SESSION_TTL_SECONDS, sessionHash, sessionToken } from "./auth.ts";
import { AccountStore } from "./store.ts";

const TIME = 1_800_000_000;
const PLAYER = "11111111-1111-4111-8111-111111111111";
const BEDROCK = "00000000-0000-0000-0009-01f64f65c7c3";
const EXPIRED_PLAYER = "22222222-2222-4222-8222-222222222222";
const NONCE = "33333333-3333-4333-8333-333333333333";
const CHANGE = "44444444-4444-4444-8444-444444444444";
const KEY = "chat.channel.global";
const SNAPSHOT = {
  version: 1,
  playerName: "TestPlayer",
  settings: { [KEY]: { status: "available", value: true } },
} as const;

let dir: string;
let file: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "storm-account-migrations-"));
  file = path.join(dir, "account.sqlite");
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** The exact statements the last image without migrations ran at startup. */
const PREVIOUS_IMAGE_STARTUP = `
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
    `;

function edit(action: (db: Database) => void): void {
  const db = new Database(file, { strict: true, create: true });
  try {
    db.run(PREVIOUS_IMAGE_STARTUP);
    action(db);
  } finally {
    db.close();
  }
}

function addSession(db: Database, token: string, player: string, end: number) {
  db.run(
    "INSERT INTO sessions (token_hash, player_id, expires_at) VALUES (?, ?, ?)",
    [sessionHash(token), player, end],
  );
}

function withStore<T>(action: (store: AccountStore) => T): T {
  const store = new AccountStore(file, TIME);
  try {
    return action(store);
  } finally {
    store.close();
  }
}

test("keeps live sessions, used links, settings and queued changes", () => {
  const [phone, desktop, bedrock, expired] = [1, 2, 3, 4].map(() =>
    sessionToken(),
  );
  if (!phone || !desktop || !bedrock || !expired) throw new Error("No tokens");
  edit((db) => {
    addSession(db, phone, PLAYER, TIME + 10);
    addSession(db, desktop, PLAYER, TIME + 20);
    addSession(db, bedrock, BEDROCK, TIME + 20);
    addSession(db, expired, EXPIRED_PLAYER, TIME);
    db.run("INSERT INTO login_nonces VALUES (?, ?)", [NONCE, TIME + 60]);
    db.run("INSERT INTO snapshots VALUES (?, ?)", [
      PLAYER,
      JSON.stringify(SNAPSHOT),
    ]);
    db.run(
      "INSERT INTO changes (id, player_id, key, value) VALUES (?, ?, ?, 'false')",
      [CHANGE, PLAYER, KEY],
    );
  });

  // The second open must find nothing left to migrate.
  const [first, second] = [0, 1].map(() =>
    withStore((store) => {
      expect(store.playerForSession(phone, TIME)).toBe(PLAYER);
      expect(store.playerForSession(bedrock, TIME)).toBe(BEDROCK);
      expect(store.playerForSession(expired, TIME - 1)).toBeNull();
      expect(store.playerForSession(phone, TIME + 10)).toBeNull();
      expect(store.playerForSession(desktop, TIME + 10)).toBe(PLAYER);
      expect(store.snapshot(PLAYER)).toEqual(SNAPSHOT);
      expect(store.pending()).toEqual([
        { id: CHANGE, playerId: PLAYER, key: KEY, value: false },
      ]);
      const replay = {
        nonce: NONCE,
        identity: { kind: "minecraft", subject: PLAYER },
        issuedAt: TIME,
        expiresAt: TIME + 60,
      } as const;
      expect(store.consume(replay, sessionToken(), TIME)).toBe(false);
      const sessions = [phone, desktop].map((token) =>
        store.session(token, TIME),
      );
      expect(sessions[0]?.accountId).toBe(sessions[1]?.accountId);
      return sessions[0];
    }),
  );
  expect(first?.source).toEqual({ kind: "minecraft", subject: PLAYER });
  expect(second).toEqual(first);
  edit((db) => {
    expect(
      db.query("SELECT kind, subject FROM identities ORDER BY subject").all(),
    ).toEqual([
      { kind: "minecraft", subject: BEDROCK },
      { kind: "minecraft", subject: PLAYER },
    ]);
  });
});

test("shortens a session that runs past the longest allowed", () => {
  const token = sessionToken();
  edit((db) => {
    addSession(db, token, PLAYER, TIME + 10 * SESSION_TTL_SECONDS.minecraft);
  });
  withStore((store) => {
    expect(store.session(token, TIME)?.expiresAt).toBe(
      TIME + SESSION_TTL_SECONDS.minecraft,
    );
  });
});

test("a database made by these steps accepts today's session limits", () => {
  // The limits are fixed in the schema. If this fails after raising one in
  // auth.ts, add a migration step. Editing the old one skips live databases.
  const longest = { minecraft: 2_592_000, discord: 2_592_000, forum: 43_200 };
  withStore((store) => {
    for (const identity of [
      { kind: "minecraft", subject: PLAYER },
      { kind: "discord", subject: "100000000000000001" },
      { kind: "forum", subject: "7654321" },
    ] as const) {
      const token = sessionToken();
      const proof = {
        nonce: crypto.randomUUID(),
        identity,
        issuedAt: TIME,
        expiresAt: TIME + 60,
      };
      expect(store.consume(proof, token, TIME)).toBe(true);
      const session = store.session(token, TIME);
      expect(session?.expiresAt).toBe(
        TIME + SESSION_TTL_SECONDS[identity.kind],
      );
    }
  });
  edit((db) => {
    const schema = db
      .query("SELECT sql FROM sqlite_master WHERE name = 'account_sessions'")
      .values()
      .join("");
    for (const [kind, seconds] of Object.entries(longest))
      expect(schema).toContain(`WHEN '${kind}' THEN ${String(seconds)}`);
  });
});

test("the previous image can still run after a rollback, without revived sessions", () => {
  const token = sessionToken();
  edit((db) => {
    addSession(db, token, PLAYER, TIME + 10);
  });
  withStore((store) => {
    store.signOut(token);
  });
  edit((db) => {
    expect(db.query("SELECT * FROM sessions").all()).toEqual([]);
    addSession(db, sessionToken(), PLAYER, TIME + 10);
  });
  withStore((store) => {
    expect(store.session(token, TIME)).toBeNull();
  });
});

test("a failed migration leaves the old database as it was", () => {
  const token = sessionToken();
  edit((db) => {
    addSession(db, token, "not-a-player", TIME + 10);
  });
  expect(() => new AccountStore(file, TIME)).toThrow("CHECK");
  edit((db) => {
    expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 0 });
    expect(db.query("SELECT player_id FROM sessions").all()).toEqual([
      { player_id: "not-a-player" },
    ]);
    expect(
      db.query("SELECT name FROM sqlite_master WHERE name = 'accounts'").all(),
    ).toEqual([]);
  });
});

test("refuses a database from a newer image", () => {
  withStore(() => null);
  edit((db) => {
    db.run("PRAGMA user_version = 99");
  });
  expect(() => new AccountStore(file, TIME)).toThrow("version 99 is newer");
});
