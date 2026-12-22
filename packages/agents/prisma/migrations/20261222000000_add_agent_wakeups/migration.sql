-- CreateTable
CREATE TABLE "agent_wakeups" (
    "id" UUID NOT NULL,
    "agent_id" UUID NOT NULL,
    "agent_key" TEXT NOT NULL,
    "hostname" TEXT,
    "machine_id" TEXT,
    "hc_terminal" TEXT,
    "hc_address" TEXT,
    "pr_number" INTEGER NOT NULL,
    "event_kind" TEXT NOT NULL,
    "head_sha" TEXT NOT NULL,
    "base_sha" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "message" TEXT NOT NULL,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "suppressed_reason" TEXT,
    "delivery_error" TEXT,
    "attempt_count" INTEGER NOT NULL DEFAULT 0,
    "claimed_at" TIMESTAMPTZ(6),
    "delivered_at" TIMESTAMPTZ(6),
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "agent_wakeups_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "agent_wakeups_agent_key_pr_number_event_kind_head_sha_base__key" ON "agent_wakeups"("agent_key", "pr_number", "event_kind", "head_sha", "base_sha");

-- CreateIndex
CREATE INDEX "agent_wakeups_status_hostname_created_at_idx" ON "agent_wakeups"("status", "hostname", "created_at");

-- CreateIndex
CREATE INDEX "agent_wakeups_status_machine_id_created_at_idx" ON "agent_wakeups"("status", "machine_id", "created_at");

-- CreateIndex
CREATE INDEX "agent_wakeups_agent_id_status_idx" ON "agent_wakeups"("agent_id", "status");

-- AddForeignKey
ALTER TABLE "agent_wakeups" ADD CONSTRAINT "agent_wakeups_agent_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "agents"("id") ON DELETE CASCADE ON UPDATE CASCADE;
