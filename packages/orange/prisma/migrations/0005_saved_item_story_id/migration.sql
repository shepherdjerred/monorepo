-- Add optional story_id to hn_saved_items so saved comments deep-link to their story thread.
ALTER TABLE "hn_saved_items" ADD COLUMN "story_id" INTEGER;
