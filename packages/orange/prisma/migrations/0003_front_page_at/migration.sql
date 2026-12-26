-- When each story first reached the front page (rank 30 or better).
ALTER TABLE "hn_story_rank_snapshots" ADD COLUMN "front_page_at" TIMESTAMPTZ(6);

-- Rows recorded in the launch run were already on the site, so their first
-- sighting says nothing about when they rose. Their submission time is closer.
UPDATE "hn_story_rank_snapshots"
SET "front_page_at" = CASE
  WHEN "first_seen_at" <= (
    SELECT MIN("first_seen_at") + INTERVAL '10 minutes'
    FROM "hn_story_rank_snapshots"
  ) THEN "story_time"
  ELSE "first_seen_at"
END
WHERE "best_rank" <= 30;

-- CreateIndex
CREATE INDEX "hn_story_rank_snapshots_front_page_at_idx" ON "hn_story_rank_snapshots"("front_page_at" DESC);

-- "homepage" used to mean every story that reached the front page, which is now
-- "all". It now means the stories on the front page at this moment.
UPDATE "hn_accounts"
SET "preferences" = jsonb_set("preferences", '{chronoFilter}', '"all"')
WHERE "preferences" ->> 'chronoFilter' = 'homepage';
