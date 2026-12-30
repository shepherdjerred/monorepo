import {
  MAIL_MAX_RETENTION_BATCH_SIZE,
  type AdminMessageDetail,
  type AdminMessageSummary,
  type AdminMessagesResponse,
  type AdminOverviewResponse,
  type AdminRetentionResponse,
  type AttemptOutcome,
  type MessageProtocol,
  type MessageReceiptResponse,
  type MessageStatus,
} from "@shepherdjerred/mail/shared/contract.ts";

export type ListMessagesFilter = {
  readonly status?: MessageStatus | "active" | "all";
  readonly clientId?: string;
  readonly tag?: string;
  readonly q?: string;
  readonly limit?: number;
  readonly offset?: number;
};

export type RelayOverviewMetadata = AdminOverviewResponse["relay"];

export type MaybePromise<T> = T | Promise<T>;

export type MailStoreOpenOptions = {
  readonly nowIso?: string;
  readonly retentionDays?: number;
};

export type EnqueueMessageInput = {
  readonly clientId: string;
  readonly protocol: MessageProtocol;
  readonly idempotencyKey?: string | null;
  readonly rfcMessageId: string;
  readonly mailFrom: string;
  readonly recipients: readonly string[];
  readonly fromHeader: string;
  readonly toHeader: string;
  readonly subject: string;
  readonly tag?: string | null;
  readonly plainBody?: string | null;
  readonly htmlBody?: string | null;
  readonly headers: Readonly<Record<string, string>>;
  readonly rawMime: Uint8Array;
  readonly nowIso?: string;
  readonly retentionDays?: number;
};

export type EnqueueMessageResult = {
  readonly message: AdminMessageSummary;
  readonly deduplicated: boolean;
};

export type ClaimedMessage = {
  readonly id: string;
  readonly clientId: string;
  readonly protocol: MessageProtocol;
  readonly rfcMessageId: string;
  readonly mailFrom: string;
  readonly recipients: string[];
  readonly rawMime: Uint8Array;
  readonly attemptCount: number;
  readonly createdAt: string;
};

export type RecordAttemptInput = {
  readonly messageId: string;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly durationMs: number;
  readonly outcome: AttemptOutcome;
  readonly nextAttemptAt?: string;
  readonly smtpCode?: number | null;
  readonly smtpResponse?: string | null;
  readonly error?: string | null;
};

export type RetryMessageResult =
  | { readonly kind: "ok"; readonly message: AdminMessageDetail }
  | { readonly kind: "not_found" }
  | { readonly kind: "invalid_status"; readonly status: MessageStatus };

export type CancelMessageOptions = {
  readonly nowIso?: string;
  readonly reason?: string;
};

export type CancelMessageResult = RetryMessageResult;

export type RetentionRunOptions = {
  readonly retentionDays: number;
  readonly nowIso?: string;
  readonly batchSize?: number;
  readonly dryRun?: boolean;
  readonly excludeIds?: readonly string[];
};

/**
 * Shared storage contract for Mail's outbox and delivery-attempt ledger,
 * satisfied by both the PostgreSQL store (`PostgresMailStore`) and the
 * synchronous SQLite store (`MailStore`) used in unit tests and migration.
 */
export type MailRepository = {
  readonly close: () => MaybePromise<void>;
  readonly ping: () => MaybePromise<boolean>;
  readonly recoverStrandedSending: (nowIso?: string) => MaybePromise<number>;
  readonly pruneExpired: (
    retentionDays: number,
    nowIso?: string,
    limit?: number,
  ) => MaybePromise<number>;
  readonly runRetention: (
    options: RetentionRunOptions,
  ) => MaybePromise<AdminRetentionResponse>;
  readonly findByIdempotencyKey: (
    clientId: string,
    idempotencyKey: string,
  ) => MaybePromise<AdminMessageSummary | null>;
  readonly enqueueMessage: (
    input: EnqueueMessageInput,
  ) => MaybePromise<EnqueueMessageResult>;
  readonly countClientMessagesSince: (
    clientId: string,
    sinceIso: string,
  ) => MaybePromise<number>;
  readonly claimNextDue: (
    nowIso?: string,
  ) => MaybePromise<ClaimedMessage | null>;
  readonly nextDueTimestamp: () => MaybePromise<string | null>;
  readonly recordAttempt: (
    input: RecordAttemptInput,
  ) => MaybePromise<AdminMessageSummary>;
  readonly retryMessage: (
    id: string,
    nowIso?: string,
  ) => MaybePromise<RetryMessageResult>;
  readonly cancelMessage: (
    id: string,
    options?: CancelMessageOptions,
  ) => MaybePromise<CancelMessageResult>;
  readonly getReceipt: (
    clientId: string,
    id: string,
  ) => MaybePromise<MessageReceiptResponse | null>;
  readonly statusCounts: () => MaybePromise<Record<MessageStatus, number>>;
  readonly getOverview: (
    relay: RelayOverviewMetadata,
    configuredClientIds?: readonly string[],
    nowIso?: string,
  ) => MaybePromise<AdminOverviewResponse>;
  readonly listMessages: (
    filter?: ListMessagesFilter,
  ) => MaybePromise<AdminMessagesResponse>;
  readonly getMessageDetail: (
    id: string,
  ) => MaybePromise<AdminMessageDetail | null>;
};

export const MAIL_MS_PER_DAY = 86_400_000;
export const MAIL_DEFAULT_RETENTION_DAYS = 30;
export const MAIL_DEFAULT_PRUNE_LIMIT = 100;
export const MAIL_RETENTION_SAMPLE_LIMIT = 25;

type NormalizedRetentionPlan =
  | { readonly kind: "noop"; readonly result: AdminRetentionResponse }
  | {
      readonly kind: "run";
      readonly dryRun: boolean;
      readonly retentionDays: number;
      readonly cutoffIso: string;
      readonly batchSize: number;
      readonly excludeIds: readonly string[];
      readonly excludeSet: ReadonlySet<string>;
    };

export function normalizeRetentionOptions(
  options: RetentionRunOptions,
): NormalizedRetentionPlan {
  const dryRun = options.dryRun ?? true;
  const nowIso = options.nowIso ?? new Date().toISOString();
  const excludeIds = [
    ...new Set((options.excludeIds ?? []).filter((id) => id.length > 0)),
  ];
  const rawBatchSize = options.batchSize ?? MAIL_DEFAULT_PRUNE_LIMIT;
  const cutoffIso = new Date(
    new Date(nowIso).getTime() -
      Math.max(0, options.retentionDays) * MAIL_MS_PER_DAY,
  ).toISOString();
  if (
    !Number.isFinite(options.retentionDays) ||
    options.retentionDays <= 0 ||
    !Number.isFinite(rawBatchSize) ||
    rawBatchSize <= 0
  ) {
    return {
      kind: "noop",
      result: {
        dryRun,
        retentionDays: Math.max(1, Math.trunc(options.retentionDays) || 1),
        cutoffIso,
        batchSize: Math.max(
          1,
          Math.min(
            Math.trunc(rawBatchSize) || 1,
            MAIL_MAX_RETENTION_BATCH_SIZE,
          ),
        ),
        candidateCount: 0,
        deletedCount: 0,
        excludedCount: excludeIds.length,
        sampleIds: [],
        hasMore: false,
      },
    };
  }
  const retentionDays = Math.trunc(options.retentionDays);
  const batchSize = Math.min(
    Math.trunc(rawBatchSize),
    MAIL_MAX_RETENTION_BATCH_SIZE,
  );
  return {
    kind: "run",
    dryRun,
    retentionDays,
    cutoffIso,
    batchSize,
    excludeIds,
    excludeSet: new Set(excludeIds),
  };
}

export function isRetentionEligibleRow(
  row: {
    readonly id: string;
    readonly status: string;
    readonly createdAt: string;
    readonly updatedAt: string;
  },
  cutoffIso: string,
  excludeSet: ReadonlySet<string>,
): boolean {
  return (
    (row.status === "sent" || row.status === "failed") &&
    row.createdAt < cutoffIso &&
    row.updatedAt < cutoffIso &&
    !excludeSet.has(row.id)
  );
}

export function buildRetentionDryRunResult(
  plan: {
    readonly retentionDays: number;
    readonly cutoffIso: string;
    readonly batchSize: number;
    readonly excludeIds: readonly string[];
  },
  rows: readonly { readonly id: string }[],
): AdminRetentionResponse {
  const hasMore = rows.length > plan.batchSize;
  const matched = hasMore ? rows.slice(0, plan.batchSize) : rows;
  return {
    dryRun: true,
    retentionDays: plan.retentionDays,
    cutoffIso: plan.cutoffIso,
    batchSize: plan.batchSize,
    candidateCount: matched.length,
    deletedCount: 0,
    excludedCount: plan.excludeIds.length,
    sampleIds: matched
      .slice(0, MAIL_RETENTION_SAMPLE_LIMIT)
      .map((row) => row.id),
    hasMore,
  };
}

export function buildRetentionDeleteResult(
  plan: {
    readonly retentionDays: number;
    readonly cutoffIso: string;
    readonly batchSize: number;
    readonly excludeIds: readonly string[];
  },
  verifiedCount: number,
  deletedRows: readonly { readonly id: string }[],
  hasMore: boolean,
): AdminRetentionResponse {
  const deletedIds = deletedRows.map((row) => row.id);
  return {
    dryRun: false,
    retentionDays: plan.retentionDays,
    cutoffIso: plan.cutoffIso,
    batchSize: plan.batchSize,
    candidateCount: verifiedCount,
    deletedCount: deletedIds.length,
    excludedCount: plan.excludeIds.length,
    sampleIds: deletedIds.slice(0, MAIL_RETENTION_SAMPLE_LIMIT),
    hasMore,
  };
}

export function normalizeIdempotencyKey(
  key: string | null | undefined,
): string | null {
  return key !== undefined && key !== null && key.length > 0 ? key : null;
}

export function formatCancelError(reason?: string): string {
  const trimmed = reason?.trim();
  return trimmed !== undefined && trimmed.length > 0
    ? `Cancelled by operator: ${trimmed}`
    : "Cancelled by operator";
}

export function resolveAttemptTransition(
  existing: {
    readonly attemptCount: number;
    readonly sentAt: string | null;
    readonly failedAt: string | null;
  },
  input: RecordAttemptInput,
): {
  readonly attemptNumber: number;
  readonly smtpCode: number | null;
  readonly smtpResponse: string | null;
  readonly errorText: string | null;
  readonly nextStatus: MessageStatus;
  readonly nextAttemptAt: string;
  readonly sentAt: string | null;
  readonly failedAt: string | null;
} {
  const attemptNumber = existing.attemptCount + 1;
  const smtpCode = input.smtpCode ?? null;
  const smtpResponse = input.smtpResponse ?? null;
  const errorText = input.outcome === "sent" ? null : (input.error ?? null);
  const nextStatus: MessageStatus =
    input.outcome === "sent"
      ? "sent"
      : input.outcome === "transient_error"
        ? "retrying"
        : "failed";
  const nextAttemptAt =
    input.outcome === "transient_error"
      ? (input.nextAttemptAt ?? input.finishedAt)
      : input.finishedAt;
  const sentAt = input.outcome === "sent" ? input.finishedAt : existing.sentAt;
  const failedAt =
    input.outcome === "permanent_error"
      ? input.finishedAt
      : input.outcome === "sent"
        ? null
        : existing.failedAt;
  return {
    attemptNumber,
    smtpCode,
    smtpResponse,
    errorText,
    nextStatus,
    nextAttemptAt,
    sentAt,
    failedAt,
  };
}
