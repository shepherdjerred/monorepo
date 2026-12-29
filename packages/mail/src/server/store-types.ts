import type {
  AdminMessageDetail,
  AdminMessageSummary,
  AdminMessagesResponse,
  AdminOverviewResponse,
  AttemptOutcome,
  MessageProtocol,
  MessageReceiptResponse,
  MessageStatus,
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
