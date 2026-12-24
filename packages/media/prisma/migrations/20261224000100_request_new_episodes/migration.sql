-- A series request can skip everything that aired before it was made. Null
-- covers every episode, as existing requests do.
ALTER TABLE "MediaRequest" ADD COLUMN "newEpisodesFrom" TIMESTAMP(3);
