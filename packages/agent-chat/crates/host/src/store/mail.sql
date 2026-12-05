CREATE TABLE IF NOT EXISTS mail_keys(
 chat TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE, hash TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS mail_peers(
 id TEXT PRIMARY KEY, host TEXT NOT NULL, incoming TEXT NOT NULL UNIQUE, outgoing TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS mail_invites(
 hash TEXT PRIMARY KEY, expires INTEGER NOT NULL, enrollment TEXT, response TEXT
);
CREATE TABLE IF NOT EXISTS mail_links_pending(
 id TEXT PRIMARY KEY, request TEXT NOT NULL, secret TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS mail_revocations(
 token TEXT PRIMARY KEY, host TEXT NOT NULL, due INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS mail_messages(
 seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
 sender TEXT NOT NULL, request_key TEXT NOT NULL, recipient TEXT NOT NULL,
 body TEXT NOT NULL, steer INTEGER NOT NULL, expected_turn TEXT,
 status TEXT NOT NULL, detail TEXT, batch TEXT, retry_at INTEGER NOT NULL DEFAULT 0,
 UNIQUE(sender,request_key)
);
CREATE INDEX IF NOT EXISTS mail_destination ON mail_messages(recipient,seq);
CREATE INDEX IF NOT EXISTS mail_origin ON mail_messages(sender,seq);
CREATE INDEX IF NOT EXISTS mail_pending ON mail_messages(status,retry_at);
CREATE INDEX IF NOT EXISTS mail_stream ON mail_messages(sender,recipient,seq) WHERE status='outbox' AND NOT steer;
CREATE INDEX IF NOT EXISTS mail_batch ON mail_messages(batch);
CREATE TABLE IF NOT EXISTS mail_attempts(
 id TEXT PRIMARY KEY REFERENCES mail_messages(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS mail_batches(
 id TEXT PRIMARY KEY, chat TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
 due INTEGER NOT NULL, sealed INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS one_pending_mail_batch ON mail_batches(chat) WHERE sealed=0;
