-- CreateTable
CREATE TABLE "agent_assignments" (
    "id" UUID NOT NULL,
    "issue_identifier" TEXT NOT NULL,
    "issue_title" TEXT,
    "issue_description" TEXT,
    "issue_effort" TEXT,
    "issue_kind" TEXT,
    "issue_labels" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "status" TEXT NOT NULL DEFAULT 'queued',
    "requested_provider" TEXT NOT NULL DEFAULT 'auto',
    "provider" TEXT,
    "requested_worker" TEXT,
    "worker_machine" TEXT,
    "runtime_kind" TEXT NOT NULL DEFAULT 'herdr',
    "session_ref" TEXT,
    "workspace_ref" TEXT,
    "branch" TEXT,
    "pr_number" INTEGER,
    "pr_url" TEXT,
    "resource_locks" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "question_summary" TEXT,
    "last_error" TEXT,
    "note" TEXT,
    "requested_by" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "dispatched_at" TIMESTAMPTZ(6),
    "completed_at" TIMESTAMPTZ(6),

    CONSTRAINT "agent_assignments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "agent_assignments_status_created_at_idx" ON "agent_assignments"("status", "created_at");

-- CreateIndex
CREATE INDEX "agent_assignments_issue_identifier_created_at_idx" ON "agent_assignments"("issue_identifier", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "agent_assignments_active_issue_uidx" ON "agent_assignments" ("issue_identifier") WHERE "status" IN ('queued', 'dispatching', 'running', 'needs_human', 'pr_ready');
