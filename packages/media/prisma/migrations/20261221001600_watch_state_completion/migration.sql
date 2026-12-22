-- Persist native Plex viewCount and completion window on WatchState so
-- rewatch completion checks (completionRequiredAfter) require a genuine new
-- Plex watch cycle rather than treating any poll after Continue as finished.
ALTER TABLE "WatchState"
  ADD COLUMN "viewCount" INTEGER,
  ADD COLUMN "completionPreviousObservedAt" TIMESTAMP(3),
  ADD COLUMN "completionObservedAt" TIMESTAMP(3),
  ADD COLUMN "bindingAuthority" TEXT,
  ADD COLUMN "settledRevision" BIGINT;
