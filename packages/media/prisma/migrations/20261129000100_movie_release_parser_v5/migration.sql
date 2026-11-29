ALTER TABLE "MovieReleaseAssessment"
  DROP CONSTRAINT "MovieReleaseAssessment_parserVersion_check",
  ADD CONSTRAINT "MovieReleaseAssessment_parserVersion_check"
    CHECK ("parserVersion" IN ('movie-release-v4', 'movie-release-v5'));
