import { Context } from "@temporalio/activity";
import { ApplicationFailure } from "@temporalio/common";
import { z } from "zod";

const CONNECTOR_AUTH_ERROR_TYPE = "ConnectorAuthError";
const CONNECTOR_DRIFT_ERROR_TYPE = "ConnectorDriftError";
const FINANCE_CONNECTOR_IDS = [
  "simplefin",
  "snaptrade",
  "teller",
  "robinhood-gold",
  "costco-graphql",
  "fidelity-netbenefits",
  "yahoo-eod",
] as const;
const ConnectorIdSchema = z.enum(FINANCE_CONNECTOR_IDS);
const ConnectorTierSchema = z.number().int().min(1).max(4);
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
      connector: ConnectorIdSchema,
      tier: ConnectorTierSchema,
      status: z.enum(["synced", "skipped", "auth_error", "drift_error"]),
      transactionsIngested: NonNegInt,
      balancesUpdated: NonNegInt,
      detail: z.string().optional(),
    }),
  ),
  totalTransactionsIngested: NonNegInt,
  totalBalancesUpdated: NonNegInt,
  authFailures: z.array(ConnectorIdSchema),
  driftFailures: z.array(ConnectorIdSchema),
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
      financeRelevant: z.boolean(),
    }),
  ),
});
const MailboxIngestResponseSchema = z.object({ ingestedCount: NonNegInt });
const DailyEnrichmentResponseSchema = z.object({
  enrichedAt: z.string(),
  transactionsProcessed: NonNegInt,
  tier1Categorized: NonNegInt,
  tier2Categorized: NonNegInt,
  tier3Categorized: NonNegInt,
  uncategorizedRemaining: NonNegInt,
});
const AdapterHealthStatusSchema = z.object({
  connector: ConnectorIdSchema,
  tier: ConnectorTierSchema,
  healthy: z.boolean(),
  status: z.enum(["ok", "auth_expired", "drift_detected", "stale", "error"]),
  lastSuccessAt: z.string().nullable(),
  detail: z.string().optional(),
});
const AdapterHealthResponseSchema = z.object({
  checkedAt: z.string(),
  adapters: z.array(AdapterHealthStatusSchema),
});

type TriggerConnectorSyncInput = {
  readonly connectors?: readonly (typeof FINANCE_CONNECTOR_IDS)[number][];
  readonly forceFullSync?: boolean;
  readonly runId?: string;
};
type TriggerConnectorSyncResult = z.infer<typeof ConnectorSyncResponseSchema>;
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
      connectors: input.connectors ?? FINANCE_CONNECTOR_IDS,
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
  if (financeRelevant.length > 0) {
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
  hb(deps, "run-daily-enrichment");
  const result = await requestJson(c.fetchImpl, {
    url: `${c.financeBaseUrl}/internal/enrichment/daily`,
    method: "POST",
    token: c.financeInternalToken,
    schema: DailyEnrichmentResponseSchema,
    label: "finance.runDailyEnrichment",
    body: input,
  });
  hb(deps, "daily-enrichment-complete");
  return result;
}

async function verifyAdapterHealth(
  input: { readonly syncResult?: TriggerConnectorSyncResult } = {},
  deps: FinanceActivityDependencies = {},
) {
  const c = resolveConfig(deps);
  hb(deps, "verify-adapter-health");
  const res = await requestJson(c.fetchImpl, {
    url: `${c.financeBaseUrl}/internal/connectors/health`,
    method: "GET",
    token: c.financeInternalToken,
    schema: AdapterHealthResponseSchema,
    label: "finance.verifyAdapterHealth",
  });
  const authFails = new Set(input.syncResult?.authFailures);
  const driftFails = new Set(input.syncResult?.driftFailures);
  const adapters = res.adapters.map((a) =>
    authFails.has(a.connector)
      ? { ...a, healthy: false, status: "auth_expired" as const }
      : driftFails.has(a.connector)
        ? { ...a, healthy: false, status: "drift_detected" as const }
        : a,
  );
  const overallStatus = adapters.some(
    (a) => a.status === "auth_expired" || a.status === "drift_detected",
  )
    ? ("action_required" as const)
    : adapters.some((a) => !a.healthy)
      ? ("degraded" as const)
      : ("healthy" as const);
  const ok = adapters.filter((a) => a.healthy).length;
  const header = `**Finance Adapter Health:** \`${overallStatus}\` (${String(ok)}/${String(adapters.length)} healthy)`;
  const lines = adapters
    .filter((a) => !a.healthy)
    .map(
      (a) =>
        `- \`${a.connector}\` (T${String(a.tier)}): \`${a.status}\`${a.detail === undefined ? "" : ` — ${a.detail}`}`,
    );
  return {
    checkedAt: res.checkedAt,
    overallStatus,
    adapters,
    summaryMarkdown:
      lines.length === 0 ? header : [header, ...lines].join("\n"),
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
  verifyAdapterHealth: (i?: Parameters<typeof verifyAdapterHealth>[0]) =>
    verifyAdapterHealth(i),
};
