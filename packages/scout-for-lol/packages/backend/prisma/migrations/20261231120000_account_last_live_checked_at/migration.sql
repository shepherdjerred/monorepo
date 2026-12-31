-- The live-game check gets its own "last checked" time, so finished-game
-- checks no longer decide when a player is next looked at for a live game.
-- One nullable column with no default: PostgreSQL changes only the catalog and
-- rewrites no row. The previous release names its columns on every read and
-- write, so it keeps running against this schema and never sees the new one.
-- A null means "never checked for a live game", which is due at once. The
-- first live scans after the release work through every account in that state,
-- 50 a scan.
-- The timeouts bound how long the change can wait for its lock on "Account".
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE "Account" ADD COLUMN "lastLiveCheckedAt" TIMESTAMPTZ (6);
