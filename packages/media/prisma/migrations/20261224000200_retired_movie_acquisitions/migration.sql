-- The retired movie-edition workflow stored its own identity and file-plan
-- formats. Nothing reads them now, and one unfinished row stops every later
-- download from being swept.

-- An unfinished movie whose files were already planned cannot resume. Close it
-- and release the movie, so a later search starts normally. Its torrent and
-- library files are untouched.
WITH closed AS (
  UPDATE "AcquisitionAttempt"
  SET state = 'obsolete',
      failure = jsonb_build_object('reason', 'retired_movie_workflow'),
      "updatedAt" = NOW()
  WHERE "identityEvidence"->>'schemaVersion' = '2'
    AND jsonb_typeof("filePlan") = 'object'
    AND state NOT IN ('completed', 'obsolete', 'rejected', 'cancelled', 'failed', 'rolled_back')
  RETURNING id
), released AS (
  DELETE FROM "AcquisitionReservation"
  WHERE "attemptId" IN (SELECT id FROM closed)
  RETURNING "mediaId", edition
)
UPDATE "MediaIntent" AS intent
SET availability = CASE WHEN EXISTS (
      SELECT 1 FROM "AssetCoverage" AS coverage
      JOIN "LibraryAsset" AS asset ON asset.id = coverage."assetId"
      WHERE coverage."mediaId" = intent."mediaId"
        AND coverage.edition = intent.edition
        AND coverage.current
        AND asset.state = 'published'
    ) THEN 'available'::"Availability" ELSE 'wanted'::"Availability" END,
    "updatedAt" = NOW()
FROM released
WHERE intent."mediaId" = released."mediaId"
  AND intent.edition = released.edition;

-- The current identity holds the same facts without the retired scope and
-- assessment, so an unplanned download can resume.
UPDATE "AcquisitionAttempt"
SET "identityEvidence" =
      ("identityEvidence" - 'scope' - 'assessment') || '{"schemaVersion": 1}'::jsonb
WHERE "identityEvidence"->>'schemaVersion' = '2';
