import { Context } from "@temporalio/activity";
import { ApplicationFailure } from "@temporalio/common";
import { z } from "zod";
import { GroomingBatchSchema, groomInBatches } from "./grooming.ts";

const CONNECTOR_AUTH_ERROR_TYPE = "ConnectorAuthError";
const CONNECTOR_DRIFT_ERROR_TYPE = "ConnectorDriftError";
const NonNegInt = z.number().int().nonnegative();
const ErrorEnvelopeSchema = z.object({
  errorCode: z.string().optional(),
  message: z.string().optional(),
});
const ConnectorSyncResponseSchema = z.object({
  runId: z.string(),
  syncedAt: z.string(),
  results: z.array(
    z.object({
      connector: z.string(),
      status: z.enum(["synced", "not_configured", "needs_login", "failing"]),
      transactionsIngested: NonNegInt,
      balancesUpdated: NonNegInt,
      detail: z.string().optional(),
    }),
  ),
});
const MailboxCursorResponseSchema = z.object({ cursor: NonNegInt });
const MailboxEventsResponseSchema = z.object({
  previousCursor: NonNegInt,
  nextCursor: NonNegInt,
  hasMore: z.boolean(),
  events: z.array(
    z.object({
      eventSeq: NonNegInt,
      messageId: z.string(),
      subject: z.string(),
      sender: z.string(),
      receivedAt: z.string(),
      excerptText: z.string().default(""),
      rawBody: z.string().optional(),
      financeRelevant: z.boolean(),
    }),
  ),
});
const MailboxIngestResponseSchema = z.object({ ingestedCount: NonNegInt });
const SourceHealthResponseSchema = z.object({
  checkedAt: z.string(),
  sources: z.array(
    z.object({
      provider: z.string(),
      name: z.string(),
      status: z.enum([
        "connected",
        "stale",
        "needs_login",
        "failing",
        "not_configured",
      ]),
      detail: z.string().nullable(),
      lastSuccessAt: z.string().nullable(),
    }),
  ),
});

/**
 * Ends a request before the shortest activity (5 minutes) does, and before
 * Bun's own limit. Finance answers a grooming batch well within it.
 */
const REQUEST_TIMEOUT_MS = 290_000;

type TriggerConnectorSyncInput = {
  /** Finance syncs every source it pulls from when this is omitted. */
  readonly connectors?: readonly string[];
  readonly forceFullSync?: boolean;
  readonly runId?: string;
};
type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;
type FinanceActivityDependencies = {
  readonly financeBaseUrl?: string;
  readonly mailboxBaseUrl?: string;
  readonly financeInternalToken?: string | undefined;
  readonly mailboxReadOnlyToken?: string | undefined;
  readonly fetchImpl?: FetchLike;
  readonly onHeartbeat?: (stage: string) => void;
};

function resolveConfig(o: FinanceActivityDependencies = {}) {
  const fin =
    o.financeBaseUrl ??
    Bun.env["FINANCE_API_URL"] ??
    "http://finance.finance.svc.cluster.local:7495";
  const mbx =
    o.mailboxBaseUrl ??
    Bun.env["MAILBOX_API_URL"] ??
    "http://mailbox.mailbox.svc.cluster.local:7496";
  return {
    financeBaseUrl: fin.replace(/\/+$/u, ""),
    mailboxBaseUrl: mbx.replace(/\/+$/u, ""),
    financeInternalToken:
      o.financeInternalToken ?? Bun.env["FINANCE_INTERNAL_TOKEN"],
    mailboxReadOnlyToken:
      o.mailboxReadOnlyToken ?? Bun.env["MAILBOX_READ_ONLY_TOKEN"],
    fetchImpl: o.fetchImpl ?? fetch,
  };
}

function hb(deps: FinanceActivityDependencies, stage: string): void {
  if (deps.onHeartbeat !== undefined) {
    deps.onHeartbeat(stage);
    return;
  }
  try {
    Context.current().heartbeat(stage);
  } catch {
    // Outside Temporal activity context.
  }
}

async function throwHttpError(
  response: Response,
  label: string,
): Promise<never> {
  const rawText = await response.text().catch(() => "");
  let parsed: z.infer<typeof ErrorEnvelopeSchema> | undefined;
  try {
    const res = ErrorEnvelopeSchema.safeParse(JSON.parse(rawText));
    parsed = res.success ? res.data : undefined;
  } catch {
    parsed = undefined;
  }
  const detail =
    parsed?.message ??
    (rawText.length > 0 ? rawText : `HTTP ${String(response.status)}`);
  const code = parsed?.errorCode;
  if (
    code === "AUTH_EXPIRED" ||
    code === CONNECTOR_AUTH_ERROR_TYPE ||
    response.status === 401 ||
    response.status === 403
  ) {
    throw ApplicationFailure.nonRetryable(
      `${label}: ${detail}`,
      CONNECTOR_AUTH_ERROR_TYPE,
    );
  }
  if (
    code === "SCHEMA_DRIFT" ||
    code === CONNECTOR_DRIFT_ERROR_TYPE ||
    response.status === 422
  ) {
    throw ApplicationFailure.nonRetryable(
      `${label}: ${detail}`,
      CONNECTOR_DRIFT_ERROR_TYPE,
    );
  }
  throw new Error(
    `${label} failed with HTTP ${String(response.status)}: ${detail}`,
  );
}

async function requestJson<T>(
  fetchImpl: FetchLike,
  req: {
    readonly url: string;
    readonly method: "GET" | "POST";
    readonly token?: string | undefined;
    readonly schema: z.ZodType<T>;
    readonly label: string;
    readonly body?: unknown;
  },
): Promise<T> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    "Content-Type": "application/json",
    ...(req.token !== undefined && req.token.length > 0
      ? { Authorization: `Bearer ${req.token}` }
      : {}),
  };
  const response = await fetchImpl(req.url, {
    method: req.method,
    headers,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    ...(req.body === undefined ? {} : { body: JSON.stringify(req.body) }),
  });
  if (!response.ok) return throwHttpError(response, req.label);
  return req.schema.parse(await response.json());
}

async function triggerConnectorSync(
  input: TriggerConnectorSyncInput = {},
  deps: FinanceActivityDependencies = {},
) {
  const c = resolveConfig(deps);
  hb(deps, "trigger-connector-sync");
  const result = await requestJson(c.fetchImpl, {
    url: `${c.financeBaseUrl}/internal/connectors/sync`,
    method: "POST",
    token: c.financeInternalToken,
    schema: ConnectorSyncResponseSchema,
    label: "finance.triggerConnectorSync",
    body: {
      ...(input.connectors === undefined
        ? {}
        : { connectors: input.connectors }),
      forceFullSync: input.forceFullSync ?? false,
      ...(input.runId === undefined ? {} : { runId: input.runId }),
    },
  });
  hb(deps, "connector-sync-complete");
  return result;
}

async function getMailboxCursor(deps: FinanceActivityDependencies = {}) {
  const c = resolveConfig(deps);
  hb(deps, "get-mailbox-cursor");
  return requestJson(c.fetchImpl, {
    url: `${c.financeBaseUrl}/internal/mailbox/cursor`,
    method: "GET",
    token: c.financeInternalToken,
    schema: MailboxCursorResponseSchema,
    label: "finance.getMailboxCursor",
  });
}

async function pollMailboxSinceCursor(
  input: { readonly cursorEventSeq?: number; readonly limit?: number } = {},
  deps: FinanceActivityDependencies = {},
) {
  const c = resolveConfig(deps);
  let sinceSeq = input.cursorEventSeq;
  if (sinceSeq === undefined) {
    const cur = await getMailboxCursor(deps);
    sinceSeq = cur.cursor;
  }
  hb(deps, "poll-mailbox-events");
  const res = await requestJson(c.fetchImpl, {
    url: `${c.mailboxBaseUrl}/api/v1/events?sinceSeq=${String(sinceSeq)}&limit=${String(input.limit ?? 100)}`,
    method: "GET",
    token: c.mailboxReadOnlyToken,
    schema: MailboxEventsResponseSchema,
    label: "mailbox.pollMailboxSinceCursor",
  });
  const financeRelevant = res.events.filter((e) => e.financeRelevant);
  let ingestedCount = 0;
  // Also without finance mail, or the same pages would be read again.
  if (financeRelevant.length > 0 || res.nextCursor > res.previousCursor) {
    hb(deps, "ingest-mailbox-events");
    const ingest = await requestJson(c.fetchImpl, {
      url: `${c.financeBaseUrl}/internal/mailbox/ingest`,
      method: "POST",
      token: c.financeInternalToken,
      schema: MailboxIngestResponseSchema,
      label: "finance.ingestMailboxEvents",
      body: {
        previousCursor: res.previousCursor,
        nextCursor: res.nextCursor,
        events: financeRelevant,
      },
    });
    ingestedCount = ingest.ingestedCount;
  }
  return {
    previousCursor: res.previousCursor,
    nextCursor: res.nextCursor,
    messagesFetched: res.events.length,
    financeRelevantCount: financeRelevant.length,
    ingestedCount,
    hasMore: res.hasMore,
  };
}

async function runDailyEnrichment(
  input: {
    readonly sinceIso?: string;
    readonly connectorSyncRunId?: string;
    readonly mailboxCursor?: number;
  } = {},
  deps: FinanceActivityDependencies = {},
) {
  const c = resolveConfig(deps);
  return groomInBatches(
    (spent) =>
      requestJson(c.fetchImpl, {
        url: `${c.financeBaseUrl}/internal/enrichment/daily`,
        method: "POST",
        token: c.financeInternalToken,
        schema: GroomingBatchSchema,
        label: "finance.runDailyEnrichment",
        body: { ...input, spent },
      }),
    () => {
      hb(deps, "run-daily-enrichment");
    },
  );
}

async function verifyAdapterHealth(deps: FinanceActivityDependencies = {}) {
  const c = resolveConfig(deps);
  hb(deps, "verify-adapter-health");
  const res = await requestJson(c.fetchImpl, {
    url: `${c.financeBaseUrl}/internal/connectors/health`,
    method: "GET",
    token: c.financeInternalToken,
    schema: SourceHealthResponseSchema,
    label: "finance.verifyAdapterHealth",
  });
  const down = res.sources.filter((source) => source.status !== "connected");
  const overallStatus = down.some((source) => source.status === "needs_login")
    ? ("action_required" as const)
    : down.length > 0
      ? ("degraded" as const)
      : ("healthy" as const);
  const header = `**Finance sources:** \`${overallStatus}\` (${String(res.sources.length - down.length)}/${String(res.sources.length)} connected)`;
  const lines = down.map(
    (source) =>
      `- ${source.name}: \`${source.status}\`${source.detail === null ? "" : ` — ${source.detail}`}`,
  );
  return {
    checkedAt: res.checkedAt,
    overallStatus,
    sources: res.sources,
    summaryMarkdown: [header, ...lines].join("\n"),
  };
}

export const financeActivityInternals = {
  CONNECTOR_AUTH_ERROR_TYPE,
  CONNECTOR_DRIFT_ERROR_TYPE,
  triggerConnectorSync,
  getMailboxCursor,
  pollMailboxSinceCursor,
  runDailyEnrichment,
  verifyAdapterHealth,
};

export const financeActivities = {
  triggerConnectorSync: (i?: TriggerConnectorSyncInput) =>
    triggerConnectorSync(i),
  getMailboxCursor: () => getMailboxCursor(),
  pollMailboxSinceCursor: (i?: Parameters<typeof pollMailboxSinceCursor>[0]) =>
    pollMailboxSinceCursor(i),
  runDailyEnrichment: (i?: Parameters<typeof runDailyEnrichment>[0]) =>
    runDailyEnrichment(i),
  verifyAdapterHealth: () => verifyAdapterHealth(),
};
