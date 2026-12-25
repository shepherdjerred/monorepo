-- New code no longer writes the epoch columns. Old pods compare them with 0, so
-- rows inserted without a value must read as 0 to them. Existing rows keep theirs.
ALTER TABLE "MediaIntent" ALTER COLUMN "automationEpoch" SET DEFAULT 0;
ALTER TABLE "Torrent" ALTER COLUMN "ownershipEpoch" SET DEFAULT 0;
ALTER TABLE "LibraryAsset" ALTER COLUMN "ownershipEpoch" SET DEFAULT 0;
ALTER TABLE "SubtitleAsset" ALTER COLUMN "ownershipEpoch" SET DEFAULT 0;
ALTER TABLE "UpgradeCleanup" ALTER COLUMN "recoveryEpoch" SET DEFAULT 0;
ALTER TABLE "NotificationDeliveryAttempt" ALTER COLUMN "recoveryEpoch" SET DEFAULT 0;
ALTER TABLE "MediaSubtitlePolicyVersion" ALTER COLUMN "recoveryEpoch" SET DEFAULT 0;
ALTER TABLE "MediaPublicationTransition" ALTER COLUMN "birthEpoch" SET DEFAULT 0;
