import { ApplicationFailure } from "@temporalio/common";
import { z } from "zod";
import {
  CONNECTOR_AUTH_ERROR_TYPE,
  CONNECTOR_DRIFT_ERROR_TYPE,
  FINANCE_CONNECTOR_IDS,
  type AdapterHealthStatus,
  type ConnectorSyncItemResult,
  type PollMailboxSinceCursorResult,
  type RunDailyEnrichmentResult,
  type TriggerConnectorSyncResult,
} from "#shared/finance/contracts.ts";

export type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export type FinanceClientConfig = {
  readonly financeBaseUrl: string;
  readonly mailboxBaseUrl: string;
  readonly financeInternalToken?: string | undefined;
  readonly mailboxReadOnlyToken?: string | undefined;
  readonly fetchImpl: FetchLike;
};

export const DEFAULT_FINANCE_API_URL =
  "http://finance.finance.svc.cluster.local:7495";
export const DEFAULT_MAILBOX_API_URL =
  "http://mailbox.mailbox.svc.cluster.local:7496";

export class ConnectorAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = CONNECTOR_AUTH_ERROR_TYPE;
  }
}

export class ConnectorDriftError extends Error {
  constructor(message: string) {
    super(message);
    this.name = CONNECTOR_DRIFT_ERROR_TYPE;
  }
}

export function resolveFinanceClientConfig(
  overrides: Partial<FinanceClientConfig> = {},
): FinanceClientConfig {
  return {
    financeBaseUrl:
      overrides.financeBaseUrl ??
      Bun.env["FINANCE_API_URL"] ??
      DEFAULT_FINANCE_API_URL,
    mailboxBaseUrl:
      overrides.mailboxBaseUrl ??
      Bun.env["MAILBOX_API_URL"] ??
      DEFAULT_MAILBOX_API_URL,
    financeInternalToken:
      overrides.financeInternalToken ?? Bun.env["FINANCE_INTERNAL_TOKEN"],
    mailboxReadOnlyToken:
      overrides.mailboxReadOnlyToken ?? Bun.env["MAILBOX_READ_ONLY_TOKEN"],
    fetchImpl: overrides.fetchImpl ?? fetch,
  };
}

const ErrorEnvelopeSchema = z.object({
  errorCode: z.string().optional(),
  message: z.string().optional(),
});

const ConnectorIdSchema = z.enum(FINANCE_CONNECTOR_IDS);
const ConnectorTierSchema = z.union([
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
]);

export const ConnectorSyncResponseSchema: z.ZodType<TriggerConnectorSyncResult> =
  z.object({
    runId: z.string(),
    syncedAt: z.string(),
    results: z.array(
      z.object({
        connector: ConnectorIdSchema,
        tier: ConnectorTierSchema,
        status: z.enum(["synced", "skipped", "auth_error", "drift_error"]),
        transactionsIngested: z.number().int().nonnegative(),
        balancesUpdated: z.number().int().nonnegative(),
        detail: z.string().optional(),
      }) satisfies z.ZodType<ConnectorSyncItemResult>,
    ),
    totalTransactionsIngested: z.number().int().nonnegative(),
    totalBalancesUpdated: z.number().int().nonnegative(),
    authFailures: z.array(ConnectorIdSchema),
    driftFailures: z.array(ConnectorIdSchema),
  });

export const MailboxEventsResponseSchema = z.object({
  previousCursor: z.number().int().nonnegative(),
  nextCursor: z.number().int().nonnegative(),
  hasMore: z.boolean(),
  events: z.array(
    z.object({
      eventSeq: z.number().int().nonnegative(),
      messageId: z.string(),
      subject: z.string(),
      sender: z.string(),
      receivedAt: z.string(),
      financeRelevant: z.boolean(),
    }),
  ),
});

export const MailboxIngestResponseSchema = z.object({
  ingestedCount: z.number().int().nonnegative(),
});

export const DailyEnrichmentResponseSchema: z.ZodType<RunDailyEnrichmentResult> =
  z.object({
    enrichedAt: z.string(),
    transactionsProcessed: z.number().int().nonnegative(),
    tier1Categorized: z.number().int().nonnegative(),
    tier2Categorized: z.number().int().nonnegative(),
    tier3Categorized: z.number().int().nonnegative(),
    uncategorizedRemaining: z.number().int().nonnegative(),
  });

export const AdapterHealthResponseSchema = z.object({
  checkedAt: z.string(),
  adapters: z.array(
    z.object({
      connector: ConnectorIdSchema,
      tier: ConnectorTierSchema,
      healthy: z.boolean(),
      status: z.enum([
        "ok",
        "auth_expired",
        "drift_detected",
        "stale",
        "error",
      ]),
      lastSuccessAt: z.string().nullable(),
      detail: z.string().optional(),
    }) satisfies z.ZodType<AdapterHealthStatus>,
  ),
});

function buildHeaders(token?: string): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    "Content-Type": "application/json",
  };
  if (token !== undefined && token.length > 0) {
    headers["Authorization"] = `Bearer ${token}`;
  }
  return headers;
}

function parseErrorEnvelope(
  rawText: string,
): z.infer<typeof ErrorEnvelopeSchema> | undefined {
  try {
    const json: unknown = JSON.parse(rawText);
    const result = ErrorEnvelopeSchema.safeParse(json);
    return result.success ? result.data : undefined;
  } catch {
    return undefined;
  }
}

function isAuthError(status: number, errorCode: string | undefined): boolean {
  return (
    errorCode === "AUTH_EXPIRED" ||
    errorCode === CONNECTOR_AUTH_ERROR_TYPE ||
    status === 401 ||
    status === 403
  );
}

function isDriftError(status: number, errorCode: string | undefined): boolean {
  return (
    errorCode === "SCHEMA_DRIFT" ||
    errorCode === CONNECTOR_DRIFT_ERROR_TYPE ||
    status === 422
  );
}

async function throwHttpError(
  response: Response,
  contextLabel: string,
): Promise<never> {
  const rawText = await response.text().catch(() => "");
  const parsedError = parseErrorEnvelope(rawText);
  const detail =
    parsedError?.message ??
    (rawText.length > 0 ? rawText : `HTTP ${String(response.status)}`);
  const errorCode = parsedError?.errorCode;

  if (isAuthError(response.status, errorCode)) {
    throw new ConnectorAuthError(`${contextLabel}: ${detail}`);
  }
  if (isDriftError(response.status, errorCode)) {
    throw new ConnectorDriftError(`${contextLabel}: ${detail}`);
  }
  throw new Error(
    `${contextLabel} failed with HTTP ${String(response.status)}: ${detail}`,
  );
}

export async function requestJson<T>(input: {
  readonly fetchImpl: FetchLike;
  readonly url: string;
  readonly method: "GET" | "POST";
  readonly token?: string | undefined;
  readonly body?: unknown;
  readonly schema: z.ZodType<T>;
  readonly contextLabel: string;
}): Promise<T> {
  const response = await input.fetchImpl(input.url, {
    method: input.method,
    headers: buildHeaders(input.token),
    ...(input.body === undefined ? {} : { body: JSON.stringify(input.body) }),
  });

  if (!response.ok) {
    return throwHttpError(response, input.contextLabel);
  }

  const payload: unknown = await response.json();
  return input.schema.parse(payload);
}

export function rethrowAsTemporalFailure(error: unknown): never {
  if (error instanceof ConnectorAuthError) {
    throw ApplicationFailure.nonRetryable(
      error.message,
      CONNECTOR_AUTH_ERROR_TYPE,
    );
  }
  if (error instanceof ConnectorDriftError) {
    throw ApplicationFailure.nonRetryable(
      error.message,
      CONNECTOR_DRIFT_ERROR_TYPE,
    );
  }
  throw error;
}

export function buildMailboxPollResult(input: {
  readonly previousCursor: number;
  readonly nextCursor: number;
  readonly messagesFetched: number;
  readonly financeRelevantCount: number;
  readonly ingestedCount: number;
  readonly hasMore: boolean;
}): PollMailboxSinceCursorResult {
  return {
    previousCursor: input.previousCursor,
    nextCursor: input.nextCursor,
    messagesFetched: input.messagesFetched,
    financeRelevantCount: input.financeRelevantCount,
    ingestedCount: input.ingestedCount,
    hasMore: input.hasMore,
  };
}
