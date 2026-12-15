-- AlterTable
ALTER TABLE "test_runs"
ADD COLUMN "test_class" TEXT NOT NULL DEFAULT 'unit',
ADD COLUMN "trigger" TEXT NOT NULL DEFAULT 'main';

-- AlterTable
ALTER TABLE "coverage_runs"
ADD COLUMN "scope" TEXT NOT NULL DEFAULT 'unit';

-- Backfill existing runs deterministically from workflow & event
UPDATE "test_runs"
SET "test_class" = CASE
  WHEN "workflow" = 'verify-extended' THEN 'integration'
  WHEN "workflow" = 'verify-browser-coverage-nightly' THEN 'browser'
  WHEN "workflow" IN ('playwright-e2e', 'playwright-media-e2e') THEN 'e2e'
  WHEN "workflow" IN ('alert-dashboard-sqlite', 'docker-e2e', 'paper-smoke-nightly') THEN 'smoke'
  WHEN "workflow" = 'design-audit-nightly' OR "workflow" LIKE 'scout-design-audit%' THEN 'design-audit'
  ELSE 'unit'
END,
"trigger" = CASE
  WHEN "event" = 'local' THEN 'local'
  WHEN "workflow" LIKE '%-nightly' OR "workflow" = 'verify-extended' OR "event" IN ('cron', 'manual') THEN 'nightly'
  WHEN "event" IN ('pull_request', 'pull_request_closed') THEN 'pr'
  ELSE 'main'
END;

UPDATE "coverage_runs" AS cr
SET "scope" = CASE
  WHEN tr."workflow" = 'verify-extended' THEN 'extended'
  WHEN tr."workflow" = 'verify-browser-coverage-nightly' THEN 'browser'
  ELSE 'unit'
END
FROM "test_runs" AS tr
WHERE cr."run_id" = tr."id";

-- CreateTable
CREATE TABLE "eval_runs" (
    "id" TEXT NOT NULL,
    "suite" TEXT NOT NULL,
    "workspace" TEXT NOT NULL,
    "cadence" TEXT NOT NULL,
    "target" TEXT,
    "commit_sha" TEXT NOT NULL,
    "branch" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "primary_metric_name" TEXT NOT NULL,
    "primary_metric_value" DOUBLE PRECISION NOT NULL,
    "primary_metric_unit" TEXT,
    "primary_threshold" DOUBLE PRECISION,
    "duration_ms" INTEGER NOT NULL,
    "started_at" TIMESTAMPTZ(6) NOT NULL,
    "s3_prefix" TEXT,
    "ingested_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "eval_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "eval_metrics" (
    "id" TEXT NOT NULL,
    "eval_run_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "value" DOUBLE PRECISION NOT NULL,
    "unit" TEXT,
    "threshold" DOUBLE PRECISION,
    "comparator" TEXT,
    "passed" BOOLEAN NOT NULL,

    CONSTRAINT "eval_metrics_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "eval_cases" (
    "id" TEXT NOT NULL,
    "eval_run_id" TEXT NOT NULL,
    "case_name" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "score" DOUBLE PRECISION,
    "duration_ms" INTEGER NOT NULL,
    "detail" TEXT,

    CONSTRAINT "eval_cases_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "test_runs_trigger_test_class_started_at_idx" ON "test_runs"("trigger", "test_class", "started_at");

-- CreateIndex
CREATE INDEX "coverage_runs_scope_created_at_idx" ON "coverage_runs"("scope", "created_at");

-- CreateIndex
CREATE INDEX "eval_runs_suite_started_at_idx" ON "eval_runs"("suite", "started_at");

-- CreateIndex
CREATE INDEX "eval_runs_started_at_idx" ON "eval_runs"("started_at");

-- CreateIndex
CREATE INDEX "eval_metrics_eval_run_id_idx" ON "eval_metrics"("eval_run_id");

-- CreateIndex
CREATE INDEX "eval_cases_eval_run_id_idx" ON "eval_cases"("eval_run_id");

-- AddForeignKey
ALTER TABLE "eval_metrics" ADD CONSTRAINT "eval_metrics_eval_run_id_fkey" FOREIGN KEY ("eval_run_id") REFERENCES "eval_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "eval_cases" ADD CONSTRAINT "eval_cases_eval_run_id_fkey" FOREIGN KEY ("eval_run_id") REFERENCES "eval_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
