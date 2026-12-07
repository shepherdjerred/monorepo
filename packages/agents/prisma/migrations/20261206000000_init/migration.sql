-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateTable
CREATE TABLE "agents" (
    "id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "parent_key" TEXT,
    "launch_id" TEXT,
    "hostname" TEXT,
    "machine_id" TEXT,
    "platform" TEXT,
    "harness" TEXT,
    "harness_version" TEXT,
    "executable" TEXT,
    "model" TEXT,
    "effort" TEXT,
    "session_id" TEXT,
    "session_file" TEXT,
    "session_link" TEXT,
    "brim_session_id" TEXT,
    "cost_provenance" TEXT,
    "herdr_core_id" TEXT,
    "hc_terminal" TEXT,
    "hc_address" TEXT,
    "herdr_space" TEXT,
    "herdr_space_name" TEXT,
    "herdr_tab" TEXT,
    "herdr_tab_name" TEXT,
    "herdr_pane" TEXT,
    "status" TEXT NOT NULL DEFAULT 'active',
    "terminal_state" TEXT,
    "started_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_heartbeat_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_activity_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ended_at" TIMESTAMPTZ(6),
    "exit_reason" TEXT,
    "seen_count" INTEGER NOT NULL DEFAULT 1,
    "first_metadata" JSONB NOT NULL DEFAULT '{}',
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "agents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_worktrees" (
    "id" UUID NOT NULL,
    "agent_id" UUID NOT NULL,
    "hostname" TEXT NOT NULL,
    "machine_id" TEXT,
    "path" TEXT NOT NULL,
    "repo" TEXT,
    "branch" TEXT,
    "head_sha" TEXT,
    "dirty" BOOLEAN NOT NULL DEFAULT false,
    "created_by_agent" BOOLEAN NOT NULL DEFAULT false,
    "is_herdr_pool" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'active',
    "first_seen_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removed_at" TIMESTAMPTZ(6),

    CONSTRAINT "agent_worktrees_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_links" (
    "id" UUID NOT NULL,
    "agent_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'related',
    "ref_id" TEXT NOT NULL,
    "title" TEXT,
    "url" TEXT,
    "status" TEXT,
    "via_link_id" UUID,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "agent_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_plans" (
    "id" UUID NOT NULL,
    "agent_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "source_path" TEXT NOT NULL,
    "machine_id" TEXT,
    "artifact_id" TEXT,
    "artifact_url" TEXT,
    "s3_key" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "bytes" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "agent_plans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_snapshots" (
    "id" UUID NOT NULL,
    "agent_id" UUID NOT NULL,
    "event_kind" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "recorded_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agent_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "brim_collectors" (
    "id" INTEGER NOT NULL,
    "collected_at" DOUBLE PRECISION NOT NULL,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "brim_collectors_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "brim_readings" (
    "kind" TEXT NOT NULL,
    "id" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "observed_at" DOUBLE PRECISION NOT NULL,
    "snapshot" JSONB,

    CONSTRAINT "brim_readings_pkey" PRIMARY KEY ("kind","id")
);

-- CreateTable
CREATE TABLE "brim_quota_history" (
    "provider" TEXT NOT NULL,
    "window_id" TEXT NOT NULL,
    "recorded_at" DOUBLE PRECISION NOT NULL,
    "data" JSONB NOT NULL,

    CONSTRAINT "brim_quota_history_pkey" PRIMARY KEY ("provider","window_id","recorded_at")
);

-- CreateTable
CREATE TABLE "herdr_priorities" (
    "core_id" TEXT NOT NULL,
    "terminal_id" TEXT NOT NULL,
    "agent_id" UUID,
    "priority" TEXT,
    "ended" BOOLEAN NOT NULL DEFAULT false,
    "revision" INTEGER NOT NULL,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "title" TEXT,
    "machine_name" TEXT,
    "origin" TEXT NOT NULL,

    CONSTRAINT "herdr_priorities_pkey" PRIMARY KEY ("core_id","terminal_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "agents_key_key" ON "agents"("key");

-- CreateIndex
CREATE INDEX "agents_status_last_heartbeat_at_idx" ON "agents"("status", "last_heartbeat_at");

-- CreateIndex
CREATE INDEX "agents_hostname_status_idx" ON "agents"("hostname", "status");

-- CreateIndex
CREATE INDEX "agents_harness_session_id_idx" ON "agents"("harness", "session_id");

-- CreateIndex
CREATE INDEX "agents_herdr_core_id_hc_terminal_idx" ON "agents"("herdr_core_id", "hc_terminal");

-- CreateIndex
CREATE INDEX "agents_parent_key_idx" ON "agents"("parent_key");

-- CreateIndex
CREATE INDEX "agent_worktrees_hostname_path_idx" ON "agent_worktrees"("hostname", "path");

-- CreateIndex
CREATE INDEX "agent_worktrees_machine_id_path_idx" ON "agent_worktrees"("machine_id", "path");

-- CreateIndex
CREATE INDEX "agent_worktrees_status_idx" ON "agent_worktrees"("status");

-- CreateIndex
CREATE UNIQUE INDEX "agent_worktrees_agent_id_hostname_path_key" ON "agent_worktrees"("agent_id", "hostname", "path");

-- CreateIndex
CREATE INDEX "agent_links_kind_ref_id_idx" ON "agent_links"("kind", "ref_id");

-- CreateIndex
CREATE INDEX "agent_links_via_link_id_idx" ON "agent_links"("via_link_id");

-- CreateIndex
CREATE UNIQUE INDEX "agent_links_agent_id_kind_ref_id_role_key" ON "agent_links"("agent_id", "kind", "ref_id", "role");

-- CreateIndex
CREATE INDEX "agent_plans_sha256_idx" ON "agent_plans"("sha256");

-- CreateIndex
CREATE UNIQUE INDEX "agent_plans_agent_id_source_path_key" ON "agent_plans"("agent_id", "source_path");

-- CreateIndex
CREATE INDEX "agent_snapshots_agent_id_recorded_at_idx" ON "agent_snapshots"("agent_id", "recorded_at");

-- CreateIndex
CREATE INDEX "brim_quota_history_recorded_at_idx" ON "brim_quota_history"("recorded_at");

-- CreateIndex
CREATE INDEX "herdr_priorities_priority_ended_idx" ON "herdr_priorities"("priority", "ended");

-- CreateIndex
CREATE INDEX "herdr_priorities_agent_id_idx" ON "herdr_priorities"("agent_id");

-- AddForeignKey
ALTER TABLE "agent_worktrees" ADD CONSTRAINT "agent_worktrees_agent_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "agents"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_links" ADD CONSTRAINT "agent_links_agent_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "agents"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_links" ADD CONSTRAINT "agent_links_via_link_id_fkey" FOREIGN KEY ("via_link_id") REFERENCES "agent_links"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_plans" ADD CONSTRAINT "agent_plans_agent_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "agents"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_snapshots" ADD CONSTRAINT "agent_snapshots_agent_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "agents"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "herdr_priorities" ADD CONSTRAINT "herdr_priorities_agent_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "agents"("id") ON DELETE SET NULL ON UPDATE CASCADE;

