-- Wave 3A-1: Drop MovieEditionChoice, MediaEditionDefinition, and MovieReleaseAssessment
-- along with their referencing constraints, indexes, and columns.

ALTER TABLE "MediaRequest" DROP CONSTRAINT IF EXISTS "movie_request_live_choice_fk";
ALTER TABLE "MediaRequest" DROP CONSTRAINT IF EXISTS "movie_request_choice_state";

ALTER TABLE "AcquisitionAttempt" DROP CONSTRAINT IF EXISTS "movie_attempt_choice_fk";
ALTER TABLE "AcquisitionAttempt" DROP CONSTRAINT IF EXISTS "movie_attempt_choice_shape";

ALTER TABLE "MediaIntent" DROP CONSTRAINT IF EXISTS "MediaIntent_editionRootId_edition_fkey";
ALTER TABLE "MediaIntent" DROP CONSTRAINT IF EXISTS "MediaIntent_named_root_check";

ALTER TABLE "LibraryAsset" DROP CONSTRAINT IF EXISTS "LibraryAsset_editionRootId_edition_fkey";
ALTER TABLE "LibraryAsset" DROP CONSTRAINT IF EXISTS "LibraryAsset_named_root_check";

DROP TABLE IF EXISTS "MovieReleaseAssessment" CASCADE;
DROP TABLE IF EXISTS "MovieEditionChoice" CASCADE;
DROP TABLE IF EXISTS "MediaEditionDefinition" CASCADE;

DROP INDEX IF EXISTS "movie_request_subject_scope_key";

ALTER TABLE "MediaRequest"
  DROP COLUMN IF EXISTS "movieEditionChoiceId",
  DROP COLUMN IF EXISTS "movieEditionChoiceRevision";

ALTER TABLE "AcquisitionAttempt"
  DROP COLUMN IF EXISTS "movieEditionChoiceId",
  DROP COLUMN IF EXISTS "movieEditionChoiceRevision",
  DROP COLUMN IF EXISTS "movieEditionAuthority";
