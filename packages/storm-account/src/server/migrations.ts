import { Database } from "bun:sqlite";
import { z } from "zod";

/**
 * One schema step. Missing steps commit together with `user_version`, so a failed
 * step changes nothing.
 *
 * An image refuses a version newer than it knows, so a release with a new step
 * cannot be rolled back to the image before it. Ship a step by itself first, and
 * keep every table that release reads and writes usable by later steps.
 */
type Migration = (db: Database, now: number) => void;

/** The schema every image created before `user_version` was used. */
function baseline(db: Database): void {
  db.run(`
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

/** GLOB patterns, because SQLite has no regular expressions. */
const HEX = "[0-9a-f]";
const PLAYER_ID = [8, 4, 4, 4, 12].map((size) => HEX.repeat(size)).join("-");

/**
 * Adds accounts and moves live sessions onto them.
 *
 * Sessions move to a new table because `sessions` requires a player ID, which
 * a Discord or forum session may not have. The old table stays, empty, so the
 * previous image still works after a rollback. It must be empty: a session
 * signed out here would otherwise come back to life there.
 */
function accounts(db: Database, now: number): void {
  db.run(`
    CREATE TABLE accounts (
      id TEXT PRIMARY KEY NOT NULL,
      created_at INTEGER NOT NULL
    ) STRICT;

    CREATE TABLE identities (
      kind TEXT NOT NULL,
      subject TEXT NOT NULL,
      account_id TEXT NOT NULL REFERENCES accounts(id),
      linked_at INTEGER NOT NULL,
      -- An identity belongs to at most one account.
      PRIMARY KEY (kind, subject),
      -- An account holds at most one identity of each kind.
      UNIQUE (account_id, kind),
      -- The key that account_sessions refers to.
      UNIQUE (account_id, kind, subject),
      -- One spelling for each subject, or the primary key could be sidestepped.
      -- length and GLOB stop at a NUL byte, so the byte count must agree.
      CHECK (length(subject) = length(CAST(subject AS BLOB))),
      CHECK (CASE kind
        WHEN 'minecraft' THEN subject GLOB '${PLAYER_ID}'
        WHEN 'discord' THEN length(subject) BETWEEN 17 AND 20 AND subject NOT GLOB '*[^0-9]*' AND subject NOT GLOB '0*'
        WHEN 'forum' THEN length(subject) BETWEEN 1 AND 10 AND subject NOT GLOB '*[^0-9]*' AND subject NOT GLOB '0*'
        ELSE 0
      END)
    ) STRICT;

    CREATE TABLE account_sessions (
      token_hash TEXT PRIMARY KEY NOT NULL,
      account_id TEXT NOT NULL,
      source_kind TEXT NOT NULL,
      source_subject TEXT NOT NULL,
      started_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      -- A SHA-256 hash, so a token cannot be stored by mistake.
      CHECK (length(token_hash) = 64 AND length(CAST(token_hash AS BLOB)) = 64
        AND token_hash NOT GLOB '*[^0-9a-f]*'),
      -- 30 days, or 12 hours from the forum. Fixed here, not read from the code:
      -- a longer session needs a new migration step for existing databases.
      CHECK (expires_at > started_at AND expires_at - started_at <= CASE source_kind
        WHEN 'minecraft' THEN 2592000
        WHEN 'discord' THEN 2592000
        WHEN 'forum' THEN 43200
        ELSE 0
      END),
      -- A session's account always owns the identity that started it, and
      -- unlinking that identity ends the session.
      FOREIGN KEY (account_id, source_kind, source_subject)
        REFERENCES identities(account_id, kind, subject) ON DELETE CASCADE
    ) STRICT;
    CREATE INDEX account_session_expiry ON account_sessions(expires_at);
    CREATE INDEX account_session_source ON account_sessions(account_id, source_kind, source_subject);

    -- Proofs of an identity are refused if issued at or before this time, which
    -- is read against the clock of whoever issues them.
    -- No foreign key: a banned forum user may have no account yet.
    CREATE TABLE identity_cutoffs (
      kind TEXT NOT NULL,
      subject TEXT NOT NULL,
      issued_through INTEGER NOT NULL,
      PRIMARY KEY (kind, subject)
    ) STRICT;

    -- Account IDs are not foreign keys: the record outlives a merged account.
    -- A null subject was erased after its identity was unlinked.
    CREATE TABLE identity_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT CHECK (id > 0),
      at INTEGER NOT NULL,
      action TEXT NOT NULL CHECK (action IN ('link', 'unlink', 'merge')),
      account_id TEXT NOT NULL,
      from_account_id TEXT,
      kind TEXT NOT NULL,
      subject TEXT,
      CHECK ((action = 'merge') = (from_account_id IS NOT NULL))
    ) STRICT;
    CREATE INDEX identity_event_subject ON identity_events(kind, subject) WHERE subject IS NOT NULL;
    CREATE INDEX identity_event_unlink ON identity_events(kind, subject, at) WHERE action = 'unlink' AND subject IS NOT NULL;
    -- The one edit allowed is erasing the subject of an unlinked identity.
    CREATE TRIGGER identity_events_no_update BEFORE UPDATE ON identity_events
      WHEN NOT (
        OLD.subject IS NOT NULL AND NEW.subject IS NULL
        AND NEW.id = OLD.id AND NEW.at = OLD.at AND NEW.action = OLD.action
        AND NEW.account_id = OLD.account_id
        AND NEW.from_account_id IS OLD.from_account_id
        AND NEW.kind = OLD.kind
        AND NOT EXISTS (SELECT 1 FROM identities WHERE kind = OLD.kind AND subject = OLD.subject)
      )
      BEGIN SELECT RAISE(ABORT, 'identity_events is append-only'); END;
    CREATE TRIGGER identity_events_no_delete BEFORE DELETE ON identity_events
      BEGIN SELECT RAISE(ABORT, 'identity_events is append-only'); END;
    -- INSERT OR REPLACE deletes the old row without firing the delete trigger.
    CREATE TRIGGER identity_events_no_replace BEFORE INSERT ON identity_events
      WHEN EXISTS (SELECT 1 FROM identity_events WHERE id = NEW.id)
      BEGIN SELECT RAISE(ABORT, 'identity_events is append-only'); END;
  `);

  const players = z
    .array(z.object({ player: z.string() }))
    .parse(
      db
        .query(
          "SELECT DISTINCT lower(player_id) AS player FROM sessions WHERE expires_at > ?",
        )
        .all(now),
    );
  for (const { player } of players) {
    const id = crypto.randomUUID();
    db.run("INSERT INTO accounts (id, created_at) VALUES (?, ?)", [id, now]);
    db.run(
      "INSERT INTO identities (kind, subject, account_id, linked_at) VALUES ('minecraft', ?, ?, ?)",
      [player, id, now],
    );
    db.run(
      "INSERT INTO identity_events (at, action, account_id, kind, subject) VALUES (?, 'link', ?, 'minecraft', ?)",
      [now, id, player],
    );
  }
  // The old table has no start time, so the longest session counts from now.
  db.run(
    `INSERT INTO account_sessions (token_hash, account_id, source_kind, source_subject, started_at, expires_at)
     SELECT s.token_hash, i.account_id, i.kind, i.subject, ?1, min(s.expires_at, ?1 + 2592000)
     FROM sessions s JOIN identities i ON i.kind = 'minecraft' AND i.subject = lower(s.player_id)
     WHERE s.expires_at > ?1`,
    [now],
  );
  db.run("DELETE FROM sessions");
}

/**
 * Adds what connecting sign-in methods needs. Nothing here changes an existing
 * row, and no route uses the new tables yet: this step ships by itself, so the
 * image that first uses them can be rolled back to one that knows this version.
 */
function connections(db: Database): void {
  db.run(`
    -- The Discord username, so an owner can recognize a stranger's. It is as
    -- private as the ID, and goes when the identity is unlinked.
    ALTER TABLE identities ADD COLUMN username TEXT
      CHECK (username IS NULL OR (kind = 'discord' AND length(username) BETWEEN 1 AND 32));

    -- A link or unlink that still needs proofs or a confirmation. One for each
    -- session, and it ends with the session.
    CREATE TABLE connection_changes (
      session_hash TEXT PRIMARY KEY NOT NULL
        REFERENCES account_sessions(token_hash) ON DELETE CASCADE,
      -- The hash of a second cookie. A stolen session token alone cannot join.
      browser_hash TEXT NOT NULL UNIQUE,
      action TEXT NOT NULL CHECK (action IN ('link', 'unlink')),
      kind TEXT NOT NULL CHECK (kind IN ('minecraft', 'discord', 'forum')),
      -- Unused proofs, as JSON.
      own_proof TEXT CHECK (own_proof IS NULL OR json_valid(own_proof)),
      added_proof TEXT CHECK (added_proof IS NULL OR json_valid(added_proof)),
      started_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      CHECK (length(browser_hash) = 64 AND length(CAST(browser_hash AS BLOB)) = 64
        AND browser_hash NOT GLOB '*[^0-9a-f]*'),
      CHECK (action = 'link' OR added_proof IS NULL),
      CHECK (expires_at > started_at AND expires_at - started_at <= 600)
    ) STRICT;
    CREATE INDEX connection_change_expiry ON connection_changes(expires_at);

    -- Why a session ended early, so the page can tell whoever still holds it.
    CREATE TABLE ended_sessions (
      token_hash TEXT PRIMARY KEY NOT NULL,
      reason TEXT NOT NULL CHECK (reason IN ('linked', 'unlinked', 'merged')),
      -- When the session would have expired anyway.
      expires_at INTEGER NOT NULL,
      CHECK (length(token_hash) = 64 AND length(CAST(token_hash AS BLOB)) = 64
        AND token_hash NOT GLOB '*[^0-9a-f]*')
    ) STRICT;
    CREATE INDEX ended_session_expiry ON ended_sessions(expires_at);

    -- What the game must tell a player about their account. It names the kind of
    -- sign-in method only, never which Discord or forum user.
    CREATE TABLE player_notices (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL UNIQUE,
      player_id TEXT NOT NULL CHECK (player_id GLOB '${PLAYER_ID}'),
      action TEXT NOT NULL CHECK (action IN ('added', 'removed')),
      kind TEXT NOT NULL CHECK (kind IN ('minecraft', 'discord', 'forum')),
      at INTEGER NOT NULL
    ) STRICT;
  `);
}

/**
 * Adds the ID that stands for an account on the forum. No code uses it yet: this
 * step ships by itself, for the same reason as the one before it.
 */
function forumSubjects(db: Database): void {
  db.run(`
    -- Random, and replaced by deleting the row. An ID the forum kept from before
    -- an unlink or a merge then matches nobody.
    CREATE TABLE forum_subjects (
      account_id TEXT PRIMARY KEY NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      subject TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL,
      -- 32 bytes as Base64url. length and GLOB stop at a NUL byte, so the byte
      -- count must agree.
      CHECK (length(subject) = 43 AND length(CAST(subject AS BLOB)) = 43
        AND subject NOT GLOB '*[^A-Za-z0-9_-]*')
    ) STRICT;
  `);
}

/** Append only: a step's position is the version it migrates to. */
const migrations: readonly Migration[] = [
  baseline,
  accounts,
  connections,
  forumSubjects,
];

function schemaVersion(db: Database): number {
  return z
    .object({ user_version: z.int().nonnegative() })
    .parse(db.query("PRAGMA user_version").get()).user_version;
}

/** Applies missing steps, and refuses a database from a newer image. */
function migrate(db: Database, now: number): void {
  db.transaction(() => {
    const current = schemaVersion(db);
    if (current > migrations.length) {
      throw new Error(
        `Storm Account database version ${String(current)} is newer than this image supports (${String(migrations.length)})`,
      );
    }
    for (const step of migrations.slice(current)) step(db, now);
    // A PRAGMA cannot take a bound value.
    db.run(`PRAGMA user_version = ${String(migrations.length)}`);
  }).immediate();
}

/** Opens the database with the settings every connection needs. */
export function openDatabase(path: string, now: number): Database {
  const db = new Database(path, { strict: true, create: true });
  // SQLite ignores foreign keys unless each connection turns them on. Write-ahead
  // logging relaxes `synchronous`, so set it afterwards: without FULL, a power
  // cut could bring back a session that was just ended.
  db.run(`
    PRAGMA busy_timeout = 3000;
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    PRAGMA foreign_keys = ON;
  `);
  migrate(db, now);
  return db;
}
