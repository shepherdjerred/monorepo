import type { Prisma } from "#generated/prisma/client/index.js";
import {
  parseNullableSqliteJson,
  parseSqliteJson,
  parseSqliteStringArray,
  readNullableBigInt,
  readNullableBool,
  readNullableInt,
  readNullableString,
  readRequiredBigInt,
  readRequiredBool,
  readRequiredInt,
  readRequiredString,
} from "#infrastructure/migration/sqlite-staging";

export function mapAlertOccurrenceRow(
  row: Record<string, unknown>,
): Prisma.AlertOccurrenceCreateManyInput {
  return {
    id: readRequiredString(row, "id"),
    source: readRequiredString(row, "source"),
    fingerprint: readRequiredString(row, "fingerprint"),
    startedAtNs: readRequiredBigInt(row, "startedAtNs"),
    openedAtNs: readRequiredBigInt(row, "openedAtNs"),
    resolvedAtNs: readNullableBigInt(row, "resolvedAtNs"),
    lastSeenAtNs: readRequiredBigInt(row, "lastSeenAtNs"),
    missingSinceNs: readNullableBigInt(row, "missingSinceNs"),
    absentSnapshots: readRequiredInt(row, "absentSnapshots"),
    firstNotifiedAtNs: readNullableBigInt(row, "firstNotifiedAtNs"),
    haNotifiedAtNs: readNullableBigInt(row, "haNotifiedAtNs"),
    lifecycleState: readRequiredString(row, "lifecycleState"),
    suppressionState: readRequiredString(row, "suppressionState"),
    resolutionSource: readNullableString(row, "resolutionSource"),
    alertname: readRequiredString(row, "alertname"),
    namespace: readNullableString(row, "namespace"),
    severity: readRequiredString(row, "severity"),
    summary: readRequiredString(row, "summary"),
    generatorUrl: readNullableString(row, "generatorUrl"),
    labels: parseSqliteJson(row, "labels"),
    annotations: parseSqliteJson(row, "annotations"),
  };
}

export function mapAlertEventRow(
  row: Record<string, unknown>,
): Prisma.AlertEventCreateManyInput {
  return {
    id: readRequiredString(row, "id"),
    occurrenceId: readRequiredString(row, "occurrenceId"),
    type: readRequiredString(row, "type"),
    occurredAtNs: readRequiredBigInt(row, "occurredAtNs"),
    source: readRequiredString(row, "source"),
    detail: parseNullableSqliteJson(row, "detail"),
  };
}

export function mapWebhookDeliveryRow(
  row: Record<string, unknown>,
): Prisma.WebhookDeliveryCreateManyInput {
  return {
    id: readRequiredString(row, "id"),
    receivedAtNs: readRequiredBigInt(row, "receivedAtNs"),
    groupKey: readRequiredString(row, "groupKey"),
    status: readRequiredString(row, "status"),
    receiver: readRequiredString(row, "receiver"),
    truncatedAlerts: readRequiredInt(row, "truncatedAlerts"),
    notificationReason: readNullableString(row, "notificationReason"),
    payloadHash: readRequiredString(row, "payloadHash"),
    occurrenceIds: parseSqliteJson(row, "occurrenceIds"),
    rawPayload: parseNullableSqliteJson(row, "rawPayload"),
    rawExpiresAtNs: readRequiredBigInt(row, "rawExpiresAtNs"),
  };
}

export function mapAlertOccurrenceLabelRow(
  row: Record<string, unknown>,
): Prisma.AlertOccurrenceLabelCreateManyInput {
  return {
    occurrenceId: readRequiredString(row, "occurrenceId"),
    key: readRequiredString(row, "key"),
    value: readRequiredString(row, "value"),
  };
}

export function mapWebhookDeliveryOccurrenceRow(
  row: Record<string, unknown>,
): Prisma.WebhookDeliveryOccurrenceCreateManyInput {
  return {
    deliveryId: readRequiredString(row, "deliveryId"),
    occurrenceId: readRequiredString(row, "occurrenceId"),
  };
}

export function mapSnapshotRunRow(
  row: Record<string, unknown>,
): Prisma.SnapshotRunCreateManyInput {
  return {
    id: readRequiredString(row, "id"),
    startedAtNs: readRequiredBigInt(row, "startedAtNs"),
    completedAtNs: readRequiredBigInt(row, "completedAtNs"),
    status: readRequiredString(row, "status"),
    activeCount: readRequiredInt(row, "activeCount"),
    openedCount: readRequiredInt(row, "openedCount"),
    resolvedCount: readRequiredInt(row, "resolvedCount"),
    error: readNullableString(row, "error"),
  };
}

export function mapEmailOutboxRow(
  row: Record<string, unknown>,
): Prisma.EmailOutboxCreateManyInput {
  return {
    id: readRequiredString(row, "id"),
    createdAtNs: readRequiredBigInt(row, "createdAtNs"),
    nextAttemptAtNs: readRequiredBigInt(row, "nextAttemptAtNs"),
    sentAtNs: readNullableBigInt(row, "sentAtNs"),
    sendingAtNs: readNullableBigInt(row, "sendingAtNs"),
    sendClaimId: readNullableString(row, "sendClaimId"),
    canceledAtNs: readNullableBigInt(row, "canceledAtNs"),
    canceledBy: readNullableString(row, "canceledBy"),
    cancellationReason: readNullableString(row, "cancellationReason"),
    attemptCount: readRequiredInt(row, "attemptCount"),
    messageId: readRequiredString(row, "messageId"),
    deliveryId: readRequiredString(row, "deliveryId"),
    occurrenceIds: parseSqliteJson(row, "occurrenceIds"),
    subject: readRequiredString(row, "subject"),
    htmlBody: readRequiredString(row, "htmlBody"),
    plainBody: readNullableString(row, "plainBody"),
    lastError: readNullableString(row, "lastError"),
  };
}

export function mapHomeAssistantOutboxRow(
  row: Record<string, unknown>,
): Prisma.HomeAssistantOutboxCreateManyInput {
  return {
    id: readRequiredString(row, "id"),
    occurrenceId: readRequiredString(row, "occurrenceId"),
    action: readRequiredString(row, "action"),
    notificationId: readRequiredString(row, "notificationId"),
    title: readNullableString(row, "title"),
    message: readNullableString(row, "message"),
    createdAtNs: readRequiredBigInt(row, "createdAtNs"),
    nextAttemptAtNs: readRequiredBigInt(row, "nextAttemptAtNs"),
    sentAtNs: readNullableBigInt(row, "sentAtNs"),
    sendingAtNs: readNullableBigInt(row, "sendingAtNs"),
    sendClaimId: readNullableString(row, "sendClaimId"),
    canceledAtNs: readNullableBigInt(row, "canceledAtNs"),
    attemptCount: readRequiredInt(row, "attemptCount"),
    lastError: readNullableString(row, "lastError"),
  };
}

export function mapOpsSnapshotRow(
  row: Record<string, unknown>,
): Prisma.OpsSnapshotCreateManyInput {
  return {
    id: readRequiredString(row, "id"),
    generatedAtNs: readRequiredBigInt(row, "generatedAtNs"),
    receivedAtNs: readRequiredBigInt(row, "receivedAtNs"),
    severity: readRequiredString(row, "severity"),
    payload: parseSqliteJson(row, "payload"),
  };
}

export function mapChangeEventRow(
  row: Record<string, unknown>,
): Prisma.ChangeEventCreateManyInput {
  return {
    id: readRequiredString(row, "id"),
    source: readRequiredString(row, "source"),
    externalId: readRequiredString(row, "externalId"),
    service: readNullableString(row, "service"),
    kind: readRequiredString(row, "kind"),
    title: readRequiredString(row, "title"),
    occurredAtNs: readRequiredBigInt(row, "occurredAtNs"),
    severity: readRequiredString(row, "severity"),
    url: readNullableString(row, "url"),
    receivedAtNs: readRequiredBigInt(row, "receivedAtNs"),
  };
}

export function mapViewerCursorRow(
  row: Record<string, unknown>,
): Prisma.ViewerCursorCreateManyInput {
  return {
    consumer: readRequiredString(row, "consumer"),
    lastSeenAtNs: readRequiredBigInt(row, "lastSeenAtNs"),
    seenSignalIds: parseSqliteJson(row, "seenSignalIds"),
  };
}

export function mapDigestRunRow(
  row: Record<string, unknown>,
): Prisma.DigestRunCreateManyInput {
  return {
    id: readRequiredString(row, "id"),
    kind: readRequiredString(row, "kind"),
    periodKey: readRequiredString(row, "periodKey"),
    status: readRequiredString(row, "status"),
    skipReason: readNullableString(row, "skipReason"),
    createdAtNs: readRequiredBigInt(row, "createdAtNs"),
    claimedAtNs: readNullableBigInt(row, "claimedAtNs"),
    sentAtNs: readNullableBigInt(row, "sentAtNs"),
    attemptCount: readRequiredInt(row, "attemptCount"),
    messageId: readRequiredString(row, "messageId"),
    subject: readNullableString(row, "subject"),
    lastError: readNullableString(row, "lastError"),
    severity: readNullableString(row, "severity"),
    summary: readNullableString(row, "summary"),
    needsMeCount: readNullableInt(row, "needsMeCount"),
    attentionCount: readNullableInt(row, "attentionCount"),
    reportPayload: parseNullableSqliteJson(row, "reportPayload"),
    htmlBody: readNullableString(row, "htmlBody"),
    plainBody: readNullableString(row, "plainBody"),
  };
}

export function mapReportRunRow(
  row: Record<string, unknown>,
): Prisma.ReportRunCreateManyInput {
  return {
    id: readRequiredString(row, "id"),
    reportType: readRequiredString(row, "reportType"),
    scheduleId: readNullableString(row, "scheduleId"),
    title: readRequiredString(row, "title"),
    eyebrow: readRequiredString(row, "eyebrow"),
    subject: readRequiredString(row, "subject"),
    mailboxFrom: readRequiredString(row, "mailboxFrom"),
    mailboxTo: readRequiredString(row, "mailboxTo"),
    execution: readRequiredString(row, "execution"),
    verdict: readRequiredString(row, "verdict"),
    deliveryStatus: readRequiredString(row, "deliveryStatus"),
    skipReason: readNullableString(row, "skipReason"),
    messageId: readNullableString(row, "messageId"),
    startedAtNs: readRequiredBigInt(row, "startedAtNs"),
    completedAtNs: readRequiredBigInt(row, "completedAtNs"),
    acceptedAtNs: readNullableBigInt(row, "acceptedAtNs"),
    receivedAtNs: readRequiredBigInt(row, "receivedAtNs"),
    prUrl: readNullableString(row, "prUrl"),
    autoMergeEnabled: readNullableBool(row, "autoMergeEnabled"),
    workflowId: readRequiredString(row, "workflowId"),
    runId: readRequiredString(row, "runId"),
    temporalUrl: readNullableString(row, "temporalUrl"),
    repoSha: readNullableString(row, "repoSha"),
    findingCount: readRequiredInt(row, "findingCount"),
    actionableFindingCount: readRequiredInt(row, "actionableFindingCount"),
    failedCheckCount: readRequiredInt(row, "failedCheckCount"),
    envelope: parseSqliteJson(row, "envelope"),
    htmlBody: readNullableString(row, "htmlBody"),
  };
}

export function mapOpsFacetRow(
  row: Record<string, unknown>,
): Prisma.OpsFacetCreateManyInput {
  return {
    key: readRequiredString(row, "key"),
    generatedAtNs: readRequiredBigInt(row, "generatedAtNs"),
    receivedAtNs: readRequiredBigInt(row, "receivedAtNs"),
    payload: parseSqliteJson(row, "payload"),
  };
}

export function mapArchivedSpanRow(
  row: Record<string, unknown>,
): Prisma.ArchivedSpanCreateManyInput {
  return {
    s3Key: readRequiredString(row, "s3_key"),
    traceId: readRequiredString(row, "trace_id"),
    spanId: readRequiredString(row, "span_id"),
    capturedAtMs: readRequiredBigInt(row, "captured_at_ms"),
    service: readRequiredString(row, "service"),
    provider: readRequiredString(row, "provider"),
    callSite: readRequiredString(row, "call_site"),
    requestModel: readNullableString(row, "request_model"),
    responseModel: readNullableString(row, "response_model"),
    responseId: readNullableString(row, "response_id"),
    finishReason: readNullableString(row, "finish_reason"),
    inputTokens: readRequiredInt(row, "input_tokens"),
    outputTokens: readRequiredInt(row, "output_tokens"),
    cacheReadTokens: readRequiredInt(row, "cache_read_tokens"),
    cacheCreationTokens: readRequiredInt(row, "cache_creation_tokens"),
    hasToolIo: readRequiredBool(row, "has_tool_io"),
    bytesCompressed: readRequiredInt(row, "bytes_compressed"),
    bytesUncompressed: readRequiredInt(row, "bytes_uncompressed"),
  };
}

export function mapArchivedTraceRow(
  row: Record<string, unknown>,
): Prisma.ArchivedTraceCreateManyInput {
  return {
    traceId: readRequiredString(row, "trace_id"),
    startedAtMs: readRequiredBigInt(row, "started_at_ms"),
    endedAtMs: readRequiredBigInt(row, "ended_at_ms"),
    spanCount: readRequiredInt(row, "span_count"),
    errorCount: readRequiredInt(row, "error_count"),
    primaryService: readRequiredString(row, "primary_service"),
    primaryProvider: readRequiredString(row, "primary_provider"),
    primaryCallSite: readRequiredString(row, "primary_call_site"),
    primaryModel: readNullableString(row, "primary_model"),
    services: parseSqliteStringArray(row, "services_json"),
    providers: parseSqliteStringArray(row, "providers_json"),
    callSites: parseSqliteStringArray(row, "call_sites_json"),
    models: parseSqliteStringArray(row, "models_json"),
    inputTokens: readRequiredBigInt(row, "input_tokens"),
    outputTokens: readRequiredBigInt(row, "output_tokens"),
    cacheReadTokens: readRequiredBigInt(row, "cache_read_tokens"),
    cacheCreationTokens: readRequiredBigInt(row, "cache_creation_tokens"),
    hasToolIo: readRequiredBool(row, "has_tool_io"),
    bytesCompressed: readRequiredBigInt(row, "bytes_compressed"),
    bytesUncompressed: readRequiredBigInt(row, "bytes_uncompressed"),
  };
}

export function mapArchiveWatermarkRow(
  row: Record<string, unknown>,
): Prisma.ArchiveWatermarkCreateManyInput {
  return {
    prefix: readRequiredString(row, "prefix"),
    lastDateKey: readRequiredString(row, "last_date_key"),
    updatedAtMs: readRequiredBigInt(row, "updated_at_ms"),
  };
}
