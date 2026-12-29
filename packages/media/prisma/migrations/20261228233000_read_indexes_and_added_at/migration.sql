-- AlterTable
ALTER TABLE "MediaItem" ADD COLUMN "addedAt" TIMESTAMP(3);

-- Backfill MediaItem."addedAt" for movies and series from each root item's
-- newest currently playable descendant's earliest recorded default-edition asset.
WITH roots AS (
  SELECT id FROM "MediaItem" WHERE kind IN ('movie', 'series')
),
tree AS (
  SELECT r.id AS "rootId", r.id AS "mediaId"
  FROM roots r
  UNION ALL
  SELECT child."parentId" AS "rootId", child.id AS "mediaId"
  FROM "MediaItem" child
  JOIN roots r ON r.id = child."parentId"
  UNION ALL
  SELECT child."parentId" AS "rootId", grandchild.id AS "mediaId"
  FROM "MediaItem" grandchild
  JOIN "MediaItem" child ON child.id = grandchild."parentId"
  JOIN roots r ON r.id = child."parentId"
),
leaf_arrival AS (
  SELECT coverage."mediaId", MIN(asset."createdAt") AS "addedAt"
  FROM "AssetCoverage" coverage
  JOIN "LibraryAsset" asset ON asset.id = coverage."assetId"
  WHERE coverage.edition = 'default'
  GROUP BY coverage."mediaId"
  HAVING BOOL_OR(coverage."current")
),
root_added AS (
  SELECT tree."rootId", MAX(leaf_arrival."addedAt") AS "addedAt"
  FROM tree
  JOIN leaf_arrival ON leaf_arrival."mediaId" = tree."mediaId"
  GROUP BY tree."rootId"
)
UPDATE "MediaItem" m
SET "addedAt" = root_added."addedAt"
FROM root_added
WHERE m.id = root_added."rootId";

-- CreateIndex
CREATE INDEX "PlaybackSession_serverMachineId_startedAt_id_idx" ON "PlaybackSession"("serverMachineId", "startedAt" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "MediaItem_kind_addedAt_id_idx" ON "MediaItem"("kind", "addedAt" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "MediaItem_kind_title_id_idx" ON "MediaItem"("kind", "title", "id");

-- CreateIndex
CREATE INDEX "MediaRequest_userId_direct_origin_id_idx" ON "MediaRequest"("userId", "direct", "origin", "id");

-- CreateIndex
CREATE INDEX "MediaRequest_direct_updatedAt_id_idx" ON "MediaRequest"("direct", "updatedAt" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "ReleaseCandidate_mediaIds_idx" ON "ReleaseCandidate" USING GIN ("mediaIds");

-- CreateIndex
CREATE INDEX "ReleaseCandidate_searchedForMediaIds_idx" ON "ReleaseCandidate" USING GIN ("searchedForMediaIds");

-- CreateIndex
CREATE INDEX "AcquisitionAttempt_mediaIds_idx" ON "AcquisitionAttempt" USING GIN ("mediaIds");

-- CreateIndex
CREATE INDEX "RetentionDecision_edition_state_updatedAt_id_idx" ON "RetentionDecision"("edition", "state", "updatedAt" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "RetentionDecision_state_createdAt_id_idx" ON "RetentionDecision"("state", "createdAt" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "Operation_targetId_kind_createdAt_idx" ON "Operation"("targetId", "kind", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "NotificationDelivery_userId_createdAt_idx" ON "NotificationDelivery"("userId", "createdAt" DESC);
