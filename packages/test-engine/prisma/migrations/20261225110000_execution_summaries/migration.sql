-- Summaries that uploads keep up to date. Nothing reads them yet.
ALTER TABLE "test_runs" ADD COLUMN "summarised_ingest_at" TIMESTAMPTZ(6);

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

    CONSTRAINT "run_workspace_stats_pkey" PRIMARY KEY ("run_id","workspace","is_browser"),
    CONSTRAINT "run_workspace_stats_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "test_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE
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
);

-- Few tests are slow or flaky, so these stay small. Prisma can't express them.
CREATE INDEX "test_day_stats_slow_idx" ON "test_day_stats"("day", "test_case_id") WHERE "over_ms"[4] > 0;
CREATE INDEX "test_day_stats_flaky_idx" ON "test_day_stats"("day", "test_case_id") WHERE "flaky" > 0;
