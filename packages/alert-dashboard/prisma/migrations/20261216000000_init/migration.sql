-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateTable
CREATE TABLE "AlertOccurrence" (
    "id" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "startedAtNs" BIGINT NOT NULL,
    "openedAtNs" BIGINT NOT NULL,
    "resolvedAtNs" BIGINT,
    "lastSeenAtNs" BIGINT NOT NULL,
    "missingSinceNs" BIGINT,
    "absentSnapshots" INTEGER NOT NULL DEFAULT 0,
    "firstNotifiedAtNs" BIGINT,
    "haNotifiedAtNs" BIGINT,
    "lifecycleState" TEXT NOT NULL,
    "suppressionState" TEXT NOT NULL,
    "resolutionSource" TEXT,
    "alertname" TEXT NOT NULL,
    "namespace" TEXT,
    "severity" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "generatorUrl" TEXT,
    "labels" JSONB NOT NULL,
    "annotations" JSONB NOT NULL,

    CONSTRAINT "AlertOccurrence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AlertEvent" (
    "id" TEXT NOT NULL,
    "occurrenceId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "occurredAtNs" BIGINT NOT NULL,
    "source" TEXT NOT NULL,
    "detail" JSONB,

    CONSTRAINT "AlertEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WebhookDelivery" (
    "id" TEXT NOT NULL,
    "receivedAtNs" BIGINT NOT NULL,
    "groupKey" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "receiver" TEXT NOT NULL,
    "truncatedAlerts" INTEGER NOT NULL DEFAULT 0,
    "notificationReason" TEXT,
    "payloadHash" TEXT NOT NULL,
    "occurrenceIds" JSONB NOT NULL,
    "rawPayload" JSONB,
    "rawExpiresAtNs" BIGINT NOT NULL,

    CONSTRAINT "WebhookDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AlertOccurrenceLabel" (
    "occurrenceId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,

    CONSTRAINT "AlertOccurrenceLabel_pkey" PRIMARY KEY ("occurrenceId","key")
);

-- CreateTable
CREATE TABLE "WebhookDeliveryOccurrence" (
    "deliveryId" TEXT NOT NULL,
    "occurrenceId" TEXT NOT NULL,

    CONSTRAINT "WebhookDeliveryOccurrence_pkey" PRIMARY KEY ("deliveryId","occurrenceId")
);

-- CreateTable
CREATE TABLE "SnapshotRun" (
    "id" TEXT NOT NULL,
    "startedAtNs" BIGINT NOT NULL,
    "completedAtNs" BIGINT NOT NULL,
    "status" TEXT NOT NULL,
    "activeCount" INTEGER NOT NULL,
    "openedCount" INTEGER NOT NULL,
    "resolvedCount" INTEGER NOT NULL,
    "error" TEXT,

    CONSTRAINT "SnapshotRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmailOutbox" (
    "id" TEXT NOT NULL,
    "createdAtNs" BIGINT NOT NULL,
    "nextAttemptAtNs" BIGINT NOT NULL,
    "sentAtNs" BIGINT,
    "sendingAtNs" BIGINT,
    "sendClaimId" TEXT,
    "canceledAtNs" BIGINT,
    "canceledBy" TEXT,
    "cancellationReason" TEXT,
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "messageId" TEXT NOT NULL,
    "deliveryId" TEXT NOT NULL,
    "occurrenceIds" JSONB NOT NULL,
    "subject" TEXT NOT NULL,
    "htmlBody" TEXT NOT NULL,
    "plainBody" TEXT,
    "lastError" TEXT,

    CONSTRAINT "EmailOutbox_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HomeAssistantOutbox" (
    "id" TEXT NOT NULL,
    "occurrenceId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "notificationId" TEXT NOT NULL,
    "title" TEXT,
    "message" TEXT,
    "createdAtNs" BIGINT NOT NULL,
    "nextAttemptAtNs" BIGINT NOT NULL,
    "sentAtNs" BIGINT,
    "sendingAtNs" BIGINT,
    "sendClaimId" TEXT,
    "canceledAtNs" BIGINT,
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,

    CONSTRAINT "HomeAssistantOutbox_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OpsSnapshot" (
    "id" TEXT NOT NULL,
    "generatedAtNs" BIGINT NOT NULL,
    "receivedAtNs" BIGINT NOT NULL,
    "severity" TEXT NOT NULL,
    "payload" JSONB NOT NULL,

    CONSTRAINT "OpsSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChangeEvent" (
    "id" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "service" TEXT,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "occurredAtNs" BIGINT NOT NULL,
    "severity" TEXT NOT NULL,
    "url" TEXT,
    "receivedAtNs" BIGINT NOT NULL,

    CONSTRAINT "ChangeEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ViewerCursor" (
    "consumer" TEXT NOT NULL,
    "lastSeenAtNs" BIGINT NOT NULL,
    "seenSignalIds" JSONB NOT NULL,

    CONSTRAINT "ViewerCursor_pkey" PRIMARY KEY ("consumer")
);

-- CreateTable
CREATE TABLE "DigestRun" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "periodKey" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "skipReason" TEXT,
    "createdAtNs" BIGINT NOT NULL,
    "claimedAtNs" BIGINT,
    "sentAtNs" BIGINT,
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "messageId" TEXT NOT NULL,
    "subject" TEXT,
    "lastError" TEXT,
    "severity" TEXT,
    "summary" TEXT,
    "needsMeCount" INTEGER,
    "attentionCount" INTEGER,
    "reportPayload" JSONB,
    "htmlBody" TEXT,
    "plainBody" TEXT,

    CONSTRAINT "DigestRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReportRun" (
    "id" TEXT NOT NULL,
    "reportType" TEXT NOT NULL,
    "scheduleId" TEXT,
    "title" TEXT NOT NULL,
    "eyebrow" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "mailboxFrom" TEXT NOT NULL,
    "mailboxTo" TEXT NOT NULL,
    "execution" TEXT NOT NULL,
    "verdict" TEXT NOT NULL,
    "deliveryStatus" TEXT NOT NULL,
    "skipReason" TEXT,
    "messageId" TEXT,
    "startedAtNs" BIGINT NOT NULL,
    "completedAtNs" BIGINT NOT NULL,
    "acceptedAtNs" BIGINT,
    "receivedAtNs" BIGINT NOT NULL,
    "prUrl" TEXT,
    "autoMergeEnabled" BOOLEAN,
    "workflowId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "temporalUrl" TEXT,
    "repoSha" TEXT,
    "findingCount" INTEGER NOT NULL,
    "actionableFindingCount" INTEGER NOT NULL,
    "failedCheckCount" INTEGER NOT NULL,
    "envelope" JSONB NOT NULL,
    "htmlBody" TEXT,

    CONSTRAINT "ReportRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OpsFacet" (
    "key" TEXT NOT NULL,
    "generatedAtNs" BIGINT NOT NULL,
    "receivedAtNs" BIGINT NOT NULL,
    "payload" JSONB NOT NULL,

    CONSTRAINT "OpsFacet_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "archived_spans" (
    "s3_key" TEXT NOT NULL,
    "trace_id" TEXT NOT NULL,
    "span_id" TEXT NOT NULL,
    "captured_at_ms" BIGINT NOT NULL,
    "service" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "call_site" TEXT NOT NULL,
    "request_model" TEXT,
    "response_model" TEXT,
    "response_id" TEXT,
    "finish_reason" TEXT,
    "input_tokens" INTEGER NOT NULL,
    "output_tokens" INTEGER NOT NULL,
    "cache_read_tokens" INTEGER NOT NULL,
    "cache_creation_tokens" INTEGER NOT NULL,
    "has_tool_io" BOOLEAN NOT NULL,
    "bytes_compressed" INTEGER NOT NULL,
    "bytes_uncompressed" INTEGER NOT NULL,

    CONSTRAINT "archived_spans_pkey" PRIMARY KEY ("s3_key")
);

-- CreateTable
CREATE TABLE "archived_traces" (
    "trace_id" TEXT NOT NULL,
    "started_at_ms" BIGINT NOT NULL,
    "ended_at_ms" BIGINT NOT NULL,
    "span_count" INTEGER NOT NULL,
    "error_count" INTEGER NOT NULL,
    "primary_service" TEXT NOT NULL,
    "primary_provider" TEXT NOT NULL,
    "primary_call_site" TEXT NOT NULL,
    "primary_model" TEXT,
    "services" TEXT[],
    "providers" TEXT[],
    "call_sites" TEXT[],
    "models" TEXT[],
    "input_tokens" BIGINT NOT NULL,
    "output_tokens" BIGINT NOT NULL,
    "cache_read_tokens" BIGINT NOT NULL,
    "cache_creation_tokens" BIGINT NOT NULL,
    "has_tool_io" BOOLEAN NOT NULL,
    "bytes_compressed" BIGINT NOT NULL,
    "bytes_uncompressed" BIGINT NOT NULL,

    CONSTRAINT "archived_traces_pkey" PRIMARY KEY ("trace_id")
);

-- CreateTable
CREATE TABLE "archive_watermarks" (
    "prefix" TEXT NOT NULL,
    "last_date_key" TEXT NOT NULL,
    "updated_at_ms" BIGINT NOT NULL,

    CONSTRAINT "archive_watermarks_pkey" PRIMARY KEY ("prefix")
);

-- CreateTable
CREATE TABLE "sqlite_cutover_state" (
    "key" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "completed_at_ns" BIGINT NOT NULL,
    "ledger_source_path" TEXT,
    "traces_source_path" TEXT,
    "table_counts" JSONB NOT NULL,
    "parity_verified" BOOLEAN NOT NULL,

    CONSTRAINT "sqlite_cutover_state_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE INDEX "AlertOccurrence_lifecycleState_openedAtNs_idx" ON "AlertOccurrence"("lifecycleState", "openedAtNs");

-- CreateIndex
CREATE INDEX "AlertOccurrence_resolvedAtNs_idx" ON "AlertOccurrence"("resolvedAtNs");

-- CreateIndex
CREATE INDEX "AlertOccurrence_severity_lifecycleState_idx" ON "AlertOccurrence"("severity", "lifecycleState");

-- CreateIndex
CREATE INDEX "AlertOccurrence_namespace_idx" ON "AlertOccurrence"("namespace");

-- CreateIndex
CREATE INDEX "AlertOccurrence_alertname_idx" ON "AlertOccurrence"("alertname");

-- CreateIndex
CREATE INDEX "AlertOccurrence_fingerprint_idx" ON "AlertOccurrence"("fingerprint");

-- CreateIndex
CREATE UNIQUE INDEX "AlertOccurrence_source_fingerprint_startedAtNs_key" ON "AlertOccurrence"("source", "fingerprint", "startedAtNs");

-- CreateIndex
CREATE INDEX "AlertEvent_occurredAtNs_type_idx" ON "AlertEvent"("occurredAtNs", "type");

-- CreateIndex
CREATE INDEX "AlertEvent_occurrenceId_occurredAtNs_idx" ON "AlertEvent"("occurrenceId", "occurredAtNs");

-- CreateIndex
CREATE INDEX "WebhookDelivery_receivedAtNs_idx" ON "WebhookDelivery"("receivedAtNs");

-- CreateIndex
CREATE INDEX "WebhookDelivery_groupKey_idx" ON "WebhookDelivery"("groupKey");

-- CreateIndex
CREATE INDEX "WebhookDelivery_rawExpiresAtNs_idx" ON "WebhookDelivery"("rawExpiresAtNs");

-- CreateIndex
CREATE INDEX "AlertOccurrenceLabel_key_value_occurrenceId_idx" ON "AlertOccurrenceLabel"("key", "value", "occurrenceId");

-- CreateIndex
CREATE INDEX "WebhookDeliveryOccurrence_occurrenceId_deliveryId_idx" ON "WebhookDeliveryOccurrence"("occurrenceId", "deliveryId");

-- CreateIndex
CREATE INDEX "SnapshotRun_completedAtNs_idx" ON "SnapshotRun"("completedAtNs");

-- CreateIndex
CREATE UNIQUE INDEX "EmailOutbox_messageId_key" ON "EmailOutbox"("messageId");

-- CreateIndex
CREATE INDEX "EmailOutbox_sentAtNs_canceledAtNs_sendingAtNs_nextAttemptAt_idx" ON "EmailOutbox"("sentAtNs", "canceledAtNs", "sendingAtNs", "nextAttemptAtNs");

-- CreateIndex
CREATE INDEX "HomeAssistantOutbox_sentAtNs_canceledAtNs_sendingAtNs_nextA_idx" ON "HomeAssistantOutbox"("sentAtNs", "canceledAtNs", "sendingAtNs", "nextAttemptAtNs");

-- CreateIndex
CREATE INDEX "HomeAssistantOutbox_occurrenceId_action_sentAtNs_canceledAt_idx" ON "HomeAssistantOutbox"("occurrenceId", "action", "sentAtNs", "canceledAtNs");

-- CreateIndex
CREATE INDEX "OpsSnapshot_generatedAtNs_id_idx" ON "OpsSnapshot"("generatedAtNs", "id");

-- CreateIndex
CREATE INDEX "ChangeEvent_occurredAtNs_idx" ON "ChangeEvent"("occurredAtNs");

-- CreateIndex
CREATE INDEX "ChangeEvent_service_occurredAtNs_idx" ON "ChangeEvent"("service", "occurredAtNs");

-- CreateIndex
CREATE UNIQUE INDEX "ChangeEvent_source_externalId_key" ON "ChangeEvent"("source", "externalId");

-- CreateIndex
CREATE UNIQUE INDEX "DigestRun_messageId_key" ON "DigestRun"("messageId");

-- CreateIndex
CREATE INDEX "DigestRun_createdAtNs_idx" ON "DigestRun"("createdAtNs");

-- CreateIndex
CREATE UNIQUE INDEX "DigestRun_kind_periodKey_key" ON "DigestRun"("kind", "periodKey");

-- CreateIndex
CREATE INDEX "ReportRun_completedAtNs_idx" ON "ReportRun"("completedAtNs");

-- CreateIndex
CREATE INDEX "ReportRun_scheduleId_completedAtNs_idx" ON "ReportRun"("scheduleId", "completedAtNs");

-- CreateIndex
CREATE INDEX "ReportRun_reportType_completedAtNs_idx" ON "ReportRun"("reportType", "completedAtNs");

-- CreateIndex
CREATE INDEX "ReportRun_verdict_completedAtNs_idx" ON "ReportRun"("verdict", "completedAtNs");

-- CreateIndex
CREATE INDEX "ReportRun_deliveryStatus_completedAtNs_idx" ON "ReportRun"("deliveryStatus", "completedAtNs");

-- CreateIndex
CREATE INDEX "OpsFacet_receivedAtNs_idx" ON "OpsFacet"("receivedAtNs");

-- CreateIndex
CREATE INDEX "idx_archived_spans_trace_id" ON "archived_spans"("trace_id", "captured_at_ms", "span_id");

-- CreateIndex
CREATE INDEX "idx_archived_spans_captured_at" ON "archived_spans"("captured_at_ms");

-- CreateIndex
CREATE INDEX "idx_archived_traces_started" ON "archived_traces"("started_at_ms" DESC, "trace_id" DESC);

-- CreateIndex
CREATE INDEX "idx_archived_traces_service" ON "archived_traces"("primary_service", "started_at_ms" DESC);

-- CreateIndex
CREATE INDEX "idx_archived_traces_workload" ON "archived_traces"("primary_call_site", "started_at_ms" DESC);

-- CreateIndex
CREATE INDEX "idx_archived_traces_provider" ON "archived_traces"("primary_provider", "started_at_ms" DESC);

-- CreateIndex
CREATE INDEX "idx_archived_traces_model" ON "archived_traces"("primary_model", "started_at_ms" DESC);

-- AddForeignKey
ALTER TABLE "AlertEvent" ADD CONSTRAINT "AlertEvent_occurrenceId_fkey" FOREIGN KEY ("occurrenceId") REFERENCES "AlertOccurrence"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AlertOccurrenceLabel" ADD CONSTRAINT "AlertOccurrenceLabel_occurrenceId_fkey" FOREIGN KEY ("occurrenceId") REFERENCES "AlertOccurrence"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WebhookDeliveryOccurrence" ADD CONSTRAINT "WebhookDeliveryOccurrence_deliveryId_fkey" FOREIGN KEY ("deliveryId") REFERENCES "WebhookDelivery"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WebhookDeliveryOccurrence" ADD CONSTRAINT "WebhookDeliveryOccurrence_occurrenceId_fkey" FOREIGN KEY ("occurrenceId") REFERENCES "AlertOccurrence"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HomeAssistantOutbox" ADD CONSTRAINT "HomeAssistantOutbox_occurrenceId_fkey" FOREIGN KEY ("occurrenceId") REFERENCES "AlertOccurrence"("id") ON DELETE CASCADE ON UPDATE CASCADE;
