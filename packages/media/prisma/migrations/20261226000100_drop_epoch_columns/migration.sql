-- Nothing has read or written these since the off switch was removed. Dropping a
-- column also drops the checks and the index that name it, so the parts of those
-- that guard something else are added back.
ALTER TABLE "MediaIntent" DROP COLUMN "automationEpoch";
ALTER TABLE "Torrent" DROP COLUMN "ownershipEpoch";
ALTER TABLE "LibraryAsset" DROP COLUMN "ownershipEpoch";
ALTER TABLE "AcquisitionAttempt" DROP COLUMN "recoveryEpoch";
ALTER TABLE "UpgradeCleanup" DROP COLUMN "recoveryEpoch";
ALTER TABLE "NotificationDelivery" DROP COLUMN "recoveryEpoch";
ALTER TABLE "MediaSubtitlePolicyVersion" DROP COLUMN "recoveryEpoch";

ALTER TABLE "NotificationDeliveryAttempt" DROP COLUMN "recoveryEpoch";
ALTER TABLE "NotificationDeliveryAttempt" ADD CONSTRAINT "NotificationDeliveryAttempt_sequence_check" CHECK (
  "attemptNumber" > 0 AND ("finishedAt" IS NULL OR "finishedAt" >= "startedAt")
);

ALTER TABLE "SubtitleAsset" DROP COLUMN "ownershipEpoch";
ALTER TABLE "SubtitleAsset" ADD CONSTRAINT "SubtitleAsset_quality_contract" CHECK (
  "qualityStatus" IN ('unverified', 'accepted', 'rejected')
  AND "storageKind" IN ('unknown', 'sidecar', 'embedded')
  AND (
    "qualityStatus" <> 'accepted'
    OR (
      "videoChecksum" IS NOT NULL AND "videoChecksum" ~ '^[a-f0-9]{64}$'
      AND "videoVersion" IS NOT NULL AND "videoVersion" >= 0
      AND (
        ("storageKind" = 'sidecar' AND "checksum" IS NOT NULL AND "checksum" ~ '^[a-f0-9]{64}$')
        OR ("storageKind" = 'embedded' AND "streamIndex" IS NOT NULL AND "streamIndex" >= 0 AND "codec" IS NOT NULL)
      )
    )
  )
);
CREATE INDEX "SubtitleAsset_assetId_state_idx" ON "SubtitleAsset"("assetId", "state");

-- The hashed intent keeps its own "birthEpoch", so stored proofs stay readable.
ALTER TABLE "MediaPublicationTransition" DROP COLUMN "birthEpoch";
ALTER TABLE "MediaPublicationTransition" ADD CONSTRAINT "media_pub_transition_valid" CHECK (
  "filePlanHash" ~ '^[a-f0-9]{64}$'
  AND "intentHash" ~ '^[a-f0-9]{64}$'
  AND COALESCE(
    intent -> 'schemaVersion' IN ('1'::jsonb, '2'::jsonb, '3'::jsonb)
    AND intent ->> 'transitionId' = id
    AND intent ->> 'attemptId' = "attemptId"
    AND intent ->> 'filePlanHash' = "filePlanHash",
    false
  )
  AND (
    (outcome IS NULL AND "outcomeHash" IS NULL)
    OR (
      outcome IS NOT NULL AND "outcomeHash" ~ '^[a-f0-9]{64}$'
      AND COALESCE(
        outcome -> 'schemaVersion' = intent -> 'schemaVersion'
        AND outcome ->> 'transitionId' = id
        AND outcome ->> 'intentHash' = "intentHash"
        AND outcome ->> 'kind' IN ('published', 'compensated'),
        false
      )
    )
  )
);

DROP TABLE "MediaRuntimeState";
