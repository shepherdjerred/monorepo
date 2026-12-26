-- Keep the 200 newest events per issue. Projects still on the old default move
-- with it; a project that chose another limit keeps its own.
ALTER TABLE "projects" ALTER COLUMN "retention_max_events" SET DEFAULT 200;

UPDATE "projects" SET "retention_max_events" = 200 WHERE "retention_max_events" = 50;
