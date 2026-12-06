-- First-session welcome and message-forwarding state for waking-hours host presence.
-- Player ids are UUID strings; instants are epoch milliseconds.

CREATE TABLE discord_host_welcome (
  player TEXT PRIMARY KEY NOT NULL,
  player_name TEXT NOT NULL,
  first_seen_ms BIGINT NOT NULL,
  welcomed_ms BIGINT,
  welcome_text TEXT,
  watch_until_ms BIGINT NOT NULL
);
