-- The start of a saved comment's text. Null for stories.
ALTER TABLE "hn_saved_items" ADD COLUMN "excerpt_snapshot" TEXT;
