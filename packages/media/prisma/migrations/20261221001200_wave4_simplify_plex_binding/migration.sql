-- Wave 4: Collapse 12 PlexClaim*/PlexBinding*/PlexWatchProjection/RetentionPlexProjection
-- tables into one simple PlexBinding table, and drop the 7 remaining series-pack PL/pgSQL
-- functions (now handled directly in TypeScript transactions).

-- 1. Drop remaining PL/pgSQL functions
DROP FUNCTION IF EXISTS public."media_series_pack_begin_commit_v1"(text) CASCADE;
DROP FUNCTION IF EXISTS public."media_series_pack_begin_inverse_v1"(text) CASCADE;
DROP FUNCTION IF EXISTS public."media_series_pack_intent_closure_v1"(jsonb) CASCADE;
DROP FUNCTION IF EXISTS public."media_series_pack_publication_scope_v1"(jsonb) CASCADE;
DROP FUNCTION IF EXISTS public."media_series_pack_current_policy_v1"("AcquisitionAttempt") CASCADE;
DROP FUNCTION IF EXISTS public."media_series_pack_asset_snapshot_v1"(text) CASCADE;
DROP FUNCTION IF EXISTS public."media_series_pack_subtitle_snapshot_v1"("SubtitleAsset") CASCADE;

-- 2. Drop the 12 overbuilt Plex claim / projection / verification tables
DROP TABLE IF EXISTS "PlexBindingVerificationReceipt" CASCADE;
DROP TABLE IF EXISTS "PlexBindingVerificationRequest" CASCADE;
DROP TABLE IF EXISTS "RetentionPlexProjection" CASCADE;
DROP TABLE IF EXISTS "PlexWatchProjection" CASCADE;
DROP TABLE IF EXISTS "PlexPathClaim" CASCADE;
DROP TABLE IF EXISTS "PlexPartClaim" CASCADE;
DROP TABLE IF EXISTS "PlexItemClaim" CASCADE;
DROP TABLE IF EXISTS "PlexClaimGroupMember" CASCADE;
DROP TABLE IF EXISTS "PlexClaimGroup" CASCADE;
DROP TABLE IF EXISTS "PlexBindingCurrent" CASCADE;
DROP TABLE IF EXISTS "PlexAssociationEvidence" CASCADE;
DROP TABLE IF EXISTS "PlexClaimValidation" CASCADE;

-- 3. Create the single clean PlexBinding table
CREATE TABLE "PlexBinding" (
    "id" TEXT NOT NULL,
    "mediaId" TEXT NOT NULL,
    "assetId" TEXT,
    "serverMachineId" TEXT NOT NULL,
    "sectionKey" TEXT NOT NULL,
    "ratingKey" TEXT NOT NULL,
    "partKey" TEXT,
    "filePath" TEXT NOT NULL,
    "verifiedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PlexBinding_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PlexBinding_mediaId_serverMachineId_key" ON "PlexBinding"("mediaId", "serverMachineId");

-- CreateIndex
CREATE INDEX "PlexBinding_ratingKey_idx" ON "PlexBinding"("ratingKey");

-- CreateIndex
CREATE INDEX "PlexBinding_assetId_idx" ON "PlexBinding"("assetId");

-- AddForeignKey
ALTER TABLE "PlexBinding" ADD CONSTRAINT "PlexBinding_mediaId_fkey" FOREIGN KEY ("mediaId") REFERENCES "MediaItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlexBinding" ADD CONSTRAINT "PlexBinding_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "LibraryAsset"("id") ON DELETE SET NULL ON UPDATE CASCADE;
