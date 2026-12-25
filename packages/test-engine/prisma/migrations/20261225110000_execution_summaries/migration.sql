-- Summaries that uploads keep up to date. Nothing reads them yet.
CREATE TABLE "run_workspace_stats" (
    "run_id" TEXT NOT NULL,
    "workspace" TEXT NOT NULL,
    "is_browser" BOOLEAN NOT NULL,
    "total" INTEGER NOT NULL,
    "passed" INTEGER NOT NULL,
    "failed" INTEGER NOT NULL,
    "flaky" INTEGER NOT NULL,
    "skipped" INTEGER NOT NULL,
    "buckets" SMALLINT[] NOT NULL,
    "bucket_counts" INTEGER[] NOT NULL,

    CONSTRAINT "run_workspace_stats_pkey" PRIMARY KEY ("run_id","workspace","is_browser")
);

CREATE TABLE "test_day_stats" (
    "test_case_id" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "total" INTEGER NOT NULL,
    "passed" INTEGER NOT NULL,
    "failed" INTEGER NOT NULL,
    "flaky" INTEGER NOT NULL,
    "skipped" INTEGER NOT NULL,
    "sum_ms" BIGINT NOT NULL,
    "max_ms" INTEGER NOT NULL,
    "over_ms" INTEGER[] NOT NULL,

    CONSTRAINT "test_day_stats_pkey" PRIMARY KEY ("test_case_id","day")
)
-- Uploads update these rows all day. Room on each page lets most updates stay
-- there and skip the indexes.
WITH (fillfactor = 50);

-- Few tests are slow or flaky, so these stay small. Prisma can't express them.
CREATE INDEX "test_day_stats_slow_idx" ON "test_day_stats"("day", "test_case_id") WHERE "over_ms"[4] > 0;
CREATE INDEX "test_day_stats_flaky_idx" ON "test_day_stats"("day", "test_case_id") WHERE "flaky" > 0;

-- Changing "test_runs" has to wait for running page queries and uploads, and
-- everything that arrives later waits behind it. So give up after 2 seconds,
-- let the others through, and try again. This must stay last: once it succeeds,
-- it blocks "test_runs" until the migration commits.
DO $$
DECLARE
  attempts CONSTANT int := 40;
BEGIN
  FOR attempt IN 1..attempts LOOP
    BEGIN
      PERFORM set_config('lock_timeout', '2s', true);
      ALTER TABLE "test_runs"
        ADD COLUMN "summarised_ingest_at" TIMESTAMPTZ(6),
        ADD COLUMN "summarised_day" DATE;
      ALTER TABLE "run_workspace_stats"
        ADD CONSTRAINT "run_workspace_stats_run_id_fkey"
        FOREIGN KEY ("run_id") REFERENCES "test_runs"("id")
        ON DELETE CASCADE ON UPDATE CASCADE;
      RETURN;
    EXCEPTION WHEN lock_not_available THEN
      IF attempt = attempts THEN
        RAISE EXCEPTION 'test_runs stayed busy for % attempts', attempts
          USING ERRCODE = 'lock_not_available',
          HINT = 'See "Database migrations" in packages/test-engine/README.md.';
      END IF;
      PERFORM pg_sleep(5);
    END;
  END LOOP;
END
$$;
