-- Wave 5.5: Historical Watch History
-- Adds PlexGuidIdentity cache and retention-proof UserWatchSummary materialized
-- across Plex (2017-present) and Tautulli (2025+) history.

CREATE TABLE "PlexGuidIdentity" (
    "plexGuid" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "tmdbId" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "year" INTEGER,
    "posterPath" TEXT,
    "resolvedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PlexGuidIdentity_pkey" PRIMARY KEY ("plexGuid")
);

CREATE INDEX "PlexGuidIdentity_kind_tmdbId_idx"
    ON "PlexGuidIdentity"("kind", "tmdbId");

CREATE TABLE "UserWatchSummary" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "tmdbId" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "year" INTEGER,
    "posterPath" TEXT,
    "watchCount" INTEGER NOT NULL DEFAULT 1,
    "episodesWatched" INTEGER NOT NULL DEFAULT 0,
    "firstWatchedAt" TIMESTAMP(3) NOT NULL,
    "lastWatchedAt" TIMESTAMP(3) NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'plex',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserWatchSummary_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "UserWatchSummary_userId_kind_tmdbId_key"
    ON "UserWatchSummary"("userId", "kind", "tmdbId");

CREATE INDEX "UserWatchSummary_userId_lastWatchedAt_idx"
    ON "UserWatchSummary"("userId", "lastWatchedAt");

CREATE INDEX "UserWatchSummary_kind_tmdbId_idx"
    ON "UserWatchSummary"("kind", "tmdbId");

ALTER TABLE "UserWatchSummary"
    ADD CONSTRAINT "UserWatchSummary_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "MediaUser"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
