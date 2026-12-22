-- Wave 2C-2: Drop recovery-hold, recovery-review, and legacy-claim tables
-- (RecoveryHold, RecoveryReview, RecoveryResponse, RecoveryReleaseReceipt,
-- LegacyClaimKnowledge, LegacyRequesterBinding).
-- Preserves watch-history/identity, acquisition, publication, retention,
-- subtitle, notification, and movie-edition tables.

DROP TABLE IF EXISTS
  "RecoveryReleaseReceipt",
  "RecoveryResponse",
  "RecoveryReview",
  "RecoveryHold",
  "LegacyRequesterBinding",
  "LegacyClaimKnowledge"
CASCADE;
