ALTER TABLE "PlaybackCollector"
  ADD COLUMN "rejectedAt" TIMESTAMP(3),
  ADD COLUMN "rejectedSessions" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "resumedAt" TIMESTAMP(3);

-- An outage before this migration may already be hidden by a later successful
-- run, so every existing collector starts with the full hold.
UPDATE "PlaybackCollector" SET "resumedAt" = now() AT TIME ZONE 'UTC';
