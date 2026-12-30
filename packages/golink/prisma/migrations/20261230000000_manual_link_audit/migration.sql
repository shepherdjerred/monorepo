-- CreateTable
CREATE TABLE "manual_link_audit_events" (
    "id" SERIAL NOT NULL,
    "short" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "actor" TEXT NOT NULL DEFAULT '',
    "previous_target_url" TEXT,
    "target_url" TEXT,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "manual_link_audit_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "manual_link_audit_events_short_id_idx" ON "manual_link_audit_events"("short", "id" DESC);

-- CreateIndex
CREATE INDEX "manual_link_audit_events_id_idx" ON "manual_link_audit_events"("id" DESC);
