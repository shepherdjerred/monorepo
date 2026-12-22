-- Wave 2B: Drop the migration wizard tables (MigrationCapture, MigrationRecord,
-- SeerrRequestApproval, AdoptionProposal, MigrationBundle,
-- MigrationBundleCapture, MigrationBundleReview).
-- Preserves watch-history/identity tables and Recovery*/Legacy* tables
-- (Wave 2C-2 drops Recovery*/Legacy* next).

ALTER TABLE "LegacyRequesterBinding"
  DROP CONSTRAINT IF EXISTS "LegacyRequesterBinding_captureId_fkey";

DROP TABLE IF EXISTS
  "MigrationBundleReview",
  "MigrationBundleCapture",
  "MigrationBundle",
  "AdoptionProposal",
  "SeerrRequestApproval",
  "MigrationRecord",
  "MigrationCapture"
CASCADE;
