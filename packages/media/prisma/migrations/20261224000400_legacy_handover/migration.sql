ALTER TABLE "MediaRequest" ADD COLUMN "origin" TEXT NOT NULL DEFAULT 'person';

CREATE TABLE "LegacyTitle" (
    "id" TEXT NOT NULL,
    "kind" "MediaKind" NOT NULL,
    "tmdbId" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "arrivingSince" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "handedOverAt" TIMESTAMP(3),
    "followRequestId" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LegacyTitle_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "LegacyTitle_kind_tmdbId_idx" ON "LegacyTitle"("kind", "tmdbId");

CREATE TABLE "LegacyExclusion" (
    "plexRatingKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LegacyExclusion_pkey" PRIMARY KEY ("plexRatingKey")
);
