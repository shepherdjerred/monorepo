-- Wave 3A-2: Collapse SubtitleReplacement* subsystem into atomic subtitle replacement.
-- Drops SubtitleReplacementReceipt, SubtitleReplacementReview, SubtitleReplacement,
-- and the now-uncalled media_subtitle_automatic_authorization_valid_v1 SQL function.

DROP FUNCTION IF EXISTS public."media_subtitle_automatic_authorization_valid_v1"("SubtitleReplacement", "SubtitleReplacementReview") CASCADE;
DROP FUNCTION IF EXISTS public."protect_subtitle_replacement"() CASCADE;
DROP FUNCTION IF EXISTS public."protect_subtitle_replacement_review"() CASCADE;

DROP TABLE IF EXISTS "SubtitleReplacementReceipt" CASCADE;
DROP TABLE IF EXISTS "SubtitleReplacementReview" CASCADE;
DROP TABLE IF EXISTS "SubtitleReplacement" CASCADE;
