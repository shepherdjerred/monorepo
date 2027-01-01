SET lock_timeout = '5s';
SET statement_timeout = '60s';

-- Which allowance paid for a call and admitted a question. Everything before
-- this column came from people who share a server.
ALTER TABLE "ExploreSpend"
ADD COLUMN "pool" TEXT NOT NULL DEFAULT 'server';
ALTER TABLE "ScoutInteractiveRun"
ADD COLUMN "pool" TEXT NOT NULL DEFAULT 'server';
