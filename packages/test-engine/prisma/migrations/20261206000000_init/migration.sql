-- CreateTable
CREATE TABLE "test_runs" (
    "id" TEXT NOT NULL,
    "pipeline_number" INTEGER NOT NULL,
    "workflow" TEXT NOT NULL,
    "commit_sha" TEXT NOT NULL,
    "branch" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "pr_number" INTEGER,
    "status" TEXT NOT NULL,
    "duration_ms" INTEGER NOT NULL,
    "started_at" TIMESTAMPTZ(6) NOT NULL,
    "s3_prefix" TEXT,
    "ingested_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "test_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "test_cases" (
    "id" TEXT NOT NULL,
    "workspace" TEXT NOT NULL,
    "suite_name" TEXT NOT NULL,
    "case_name" TEXT NOT NULL,
    "file_path" TEXT,
    "runner" TEXT NOT NULL,
    "first_seen_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "test_cases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "test_executions" (
    "id" TEXT NOT NULL,
    "run_id" TEXT NOT NULL,
    "test_case_id" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "duration_ms" INTEGER NOT NULL,
    "retries" INTEGER NOT NULL DEFAULT 0,
    "failure_kind" TEXT,
    "failure_message" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "test_executions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "coverage_runs" (
    "id" TEXT NOT NULL,
    "run_id" TEXT NOT NULL,
    "total_lines" INTEGER NOT NULL,
    "covered_lines" INTEGER NOT NULL,
    "total_functions" INTEGER NOT NULL,
    "covered_functions" INTEGER NOT NULL,
    "total_branches" INTEGER NOT NULL,
    "covered_branches" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "coverage_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "workspace_coverages" (
    "id" TEXT NOT NULL,
    "coverage_run_id" TEXT NOT NULL,
    "workspace" TEXT NOT NULL,
    "format" TEXT NOT NULL,
    "lines_total" INTEGER NOT NULL,
    "lines_covered" INTEGER NOT NULL,
    "functions_total" INTEGER NOT NULL,
    "functions_covered" INTEGER NOT NULL,
    "branches_total" INTEGER NOT NULL,
    "branches_covered" INTEGER NOT NULL,
    "s3_key" TEXT,

    CONSTRAINT "workspace_coverages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "test_runs_started_at_idx" ON "test_runs"("started_at");

-- CreateIndex
CREATE UNIQUE INDEX "test_runs_pipeline_number_workflow_key" ON "test_runs"("pipeline_number", "workflow");

-- CreateIndex
CREATE UNIQUE INDEX "test_cases_workspace_suite_name_case_name_key" ON "test_cases"("workspace", "suite_name", "case_name");

-- CreateIndex
CREATE INDEX "test_executions_test_case_id_created_at_idx" ON "test_executions"("test_case_id", "created_at");

-- CreateIndex
CREATE INDEX "test_executions_run_id_status_idx" ON "test_executions"("run_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "coverage_runs_run_id_key" ON "coverage_runs"("run_id");

-- CreateIndex
CREATE UNIQUE INDEX "workspace_coverages_coverage_run_id_workspace_format_key" ON "workspace_coverages"("coverage_run_id", "workspace", "format");

-- AddForeignKey
ALTER TABLE "test_executions" ADD CONSTRAINT "test_executions_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "test_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "test_executions" ADD CONSTRAINT "test_executions_test_case_id_fkey" FOREIGN KEY ("test_case_id") REFERENCES "test_cases"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coverage_runs" ADD CONSTRAINT "coverage_runs_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "test_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workspace_coverages" ADD CONSTRAINT "workspace_coverages_coverage_run_id_fkey" FOREIGN KEY ("coverage_run_id") REFERENCES "coverage_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
