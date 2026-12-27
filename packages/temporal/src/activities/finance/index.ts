import { Context } from "@temporalio/activity";
import {
  FINANCE_CONNECTOR_IDS,
  type AdapterHealthStatus,
  type PollMailboxSinceCursorInput,
  type PollMailboxSinceCursorResult,
  type RunDailyEnrichmentInput,
  type RunDailyEnrichmentResult,
  type TriggerConnectorSyncInput,
  type TriggerConnectorSyncResult,
  type VerifyAdapterHealthInput,
  type VerifyAdapterHealthResult,
} from "#shared/finance/contracts.ts";
import {
  AdapterHealthResponseSchema,
  buildMailboxPollResult,
  ConnectorSyncResponseSchema,
  DailyEnrichmentResponseSchema,
  MailboxEventsResponseSchema,
  MailboxIngestResponseSchema,
  requestJson,
  resolveFinanceClientConfig,
  rethrowAsTemporalFailure,
  type FinanceClientConfig,
} from "./client.ts";

export type FinanceActivityDependencies = Partial<FinanceClientConfig> & {
  readonly onHeartbeat?: (stage: string) => void;
};

function defaultHeartbeat(stage: string): void {
  try {
    Context.current().heartbeat(stage);
  } catch {
    // Running outside a Temporal activity context (e.g., unit test).
  }
}

function trimTrailingSlash(url: string): string {
  return url.endsWith("/") ? url.slice(0, -1) : url;
}

/**
 * Triggers Tier 1–4 connector sync via the internal finance service
 * (SimpleFIN, SnapTrade, Teller, Robinhood Gold/Nummus, Costco GraphQL,
 * Fidelity NetBenefits, Yahoo EOD).
 */
export async function triggerConnectorSync(
  input: TriggerConnectorSyncInput = {},
  dependencies: FinanceActivityDependencies = {},
): Promise<TriggerConnectorSyncResult> {
  const config = resolveFinanceClientConfig(dependencies);
  const heartbeat = dependencies.onHeartbeat ?? defaultHeartbeat;
  const connectors = input.connectors ?? FINANCE_CONNECTOR_IDS;

  try {
    heartbeat("trigger-connector-sync");
    const result = await requestJson({
      fetchImpl: config.fetchImpl,
      url: `${trimTrailingSlash(config.financeBaseUrl)}/internal/connectors/sync`,
      method: "POST",
      token: config.financeInternalToken,
      body: {
        connectors,
        forceFullSync: input.forceFullSync ?? false,
        ...(input.runId === undefined ? {} : { runId: input.runId }),
      },
      schema: ConnectorSyncResponseSchema,
      contextLabel: "finance.triggerConnectorSync",
    });
    heartbeat("connector-sync-complete");
    return result;
  } catch (error: unknown) {
    rethrowAsTemporalFailure(error);
  }
}

/**
 * Fetches new finance-relevant emails from `packages/mailbox` using its
 * `read_only` consumer token and monotonic `eventSeq` cursor, then submits
 * matching events to `packages/finance` for ingestion.
 */
export async function pollMailboxSinceCursor(
  input: PollMailboxSinceCursorInput = {},
  dependencies: FinanceActivityDependencies = {},
): Promise<PollMailboxSinceCursorResult> {
  const config = resolveFinanceClientConfig(dependencies);
  const heartbeat = dependencies.onHeartbeat ?? defaultHeartbeat;
  const cursorEventSeq = input.cursorEventSeq ?? 0;
  const limit = input.limit ?? 100;

  try {
    heartbeat("poll-mailbox-events");
    const query = new URLSearchParams({
      sinceSeq: String(cursorEventSeq),
      limit: String(limit),
    });
    const eventsResponse = await requestJson({
      fetchImpl: config.fetchImpl,
      url: `${trimTrailingSlash(config.mailboxBaseUrl)}/api/v1/events?${query.toString()}`,
      method: "GET",
      token: config.mailboxReadOnlyToken,
      schema: MailboxEventsResponseSchema,
      contextLabel: "mailbox.pollMailboxSinceCursor",
    });

    const financeRelevant = eventsResponse.events.filter(
      (event) => event.financeRelevant,
    );

    let ingestedCount = 0;
    if (financeRelevant.length > 0) {
      heartbeat("ingest-mailbox-events");
      const ingestResponse = await requestJson({
        fetchImpl: config.fetchImpl,
        url: `${trimTrailingSlash(config.financeBaseUrl)}/internal/mailbox/ingest`,
        method: "POST",
        token: config.financeInternalToken,
        body: {
          previousCursor: eventsResponse.previousCursor,
          nextCursor: eventsResponse.nextCursor,
          events: financeRelevant,
        },
        schema: MailboxIngestResponseSchema,
        contextLabel: "finance.ingestMailboxEvents",
      });
      ingestedCount = ingestResponse.ingestedCount;
    }

    return buildMailboxPollResult({
      previousCursor: eventsResponse.previousCursor,
      nextCursor: eventsResponse.nextCursor,
      messagesFetched: eventsResponse.events.length,
      financeRelevantCount: financeRelevant.length,
      ingestedCount,
      hasMore: eventsResponse.hasMore,
    });
  } catch (error: unknown) {
    rethrowAsTemporalFailure(error);
  }
}

/**
 * Triggers `packages/finance` daily enrichment and Tier 1–3 categorization.
 */
export async function runDailyEnrichment(
  input: RunDailyEnrichmentInput = {},
  dependencies: FinanceActivityDependencies = {},
): Promise<RunDailyEnrichmentResult> {
  const config = resolveFinanceClientConfig(dependencies);
  const heartbeat = dependencies.onHeartbeat ?? defaultHeartbeat;

  try {
    heartbeat("run-daily-enrichment");
    const result = await requestJson({
      fetchImpl: config.fetchImpl,
      url: `${trimTrailingSlash(config.financeBaseUrl)}/internal/enrichment/daily`,
      method: "POST",
      token: config.financeInternalToken,
      body: {
        ...(input.sinceIso === undefined ? {} : { sinceIso: input.sinceIso }),
        ...(input.connectorSyncRunId === undefined
          ? {}
          : { connectorSyncRunId: input.connectorSyncRunId }),
        ...(input.mailboxCursor === undefined
          ? {}
          : { mailboxCursor: input.mailboxCursor }),
      },
      schema: DailyEnrichmentResponseSchema,
      contextLabel: "finance.runDailyEnrichment",
    });
    heartbeat("daily-enrichment-complete");
    return result;
  } catch (error: unknown) {
    rethrowAsTemporalFailure(error);
  }
}

function classifyOverallHealth(
  adapters: readonly AdapterHealthStatus[],
): "healthy" | "degraded" | "action_required" {
  if (
    adapters.some(
      (adapter) =>
        adapter.status === "auth_expired" ||
        adapter.status === "drift_detected",
    )
  ) {
    return "action_required";
  }
  if (adapters.some((adapter) => !adapter.healthy)) {
    return "degraded";
  }
  return "healthy";
}

function formatHealthSummaryMarkdown(
  overallStatus: "healthy" | "degraded" | "action_required",
  adapters: readonly AdapterHealthStatus[],
): string {
  const header = `**Finance Adapter Health:** \`${overallStatus}\` (${String(
    adapters.filter((adapter) => adapter.healthy).length,
  )}/${String(adapters.length)} healthy)`;
  const unhealthy = adapters.filter((adapter) => !adapter.healthy);
  if (unhealthy.length === 0) {
    return header;
  }
  const lines = unhealthy.map((adapter) => {
    const detail = adapter.detail === undefined ? "" : ` — ${adapter.detail}`;
    return `- \`${adapter.connector}\` (T${String(adapter.tier)}): \`${adapter.status}\`${detail}`;
  });
  return [header, ...lines].join("\n");
}

/**
 * Runs drift/auth checks across finance connectors and returns a structured
 * summary suitable for Discord or daily digest notification.
 */
export async function verifyAdapterHealth(
  input: VerifyAdapterHealthInput = {},
  dependencies: FinanceActivityDependencies = {},
): Promise<VerifyAdapterHealthResult> {
  const config = resolveFinanceClientConfig(dependencies);
  const heartbeat = dependencies.onHeartbeat ?? defaultHeartbeat;

  try {
    heartbeat("verify-adapter-health");
    const response = await requestJson({
      fetchImpl: config.fetchImpl,
      url: `${trimTrailingSlash(config.financeBaseUrl)}/internal/connectors/health`,
      method: "GET",
      token: config.financeInternalToken,
      schema: AdapterHealthResponseSchema,
      contextLabel: "finance.verifyAdapterHealth",
    });

    const syncAuthFailures = new Set(input.syncResult?.authFailures);
    const syncDriftFailures = new Set(input.syncResult?.driftFailures);

    const adapters: AdapterHealthStatus[] = response.adapters.map((adapter) => {
      if (syncAuthFailures.has(adapter.connector)) {
        return {
          ...adapter,
          healthy: false,
          status: "auth_expired",
        };
      }
      if (syncDriftFailures.has(adapter.connector)) {
        return {
          ...adapter,
          healthy: false,
          status: "drift_detected",
        };
      }
      return adapter;
    });

    const overallStatus = classifyOverallHealth(adapters);
    return {
      checkedAt: response.checkedAt,
      overallStatus,
      adapters,
      summaryMarkdown: formatHealthSummaryMarkdown(overallStatus, adapters),
    };
  } catch (error: unknown) {
    rethrowAsTemporalFailure(error);
  }
}

export const financeActivities = {
  triggerConnectorSync: (input?: TriggerConnectorSyncInput) =>
    triggerConnectorSync(input),
  pollMailboxSinceCursor: (input?: PollMailboxSinceCursorInput) =>
    pollMailboxSinceCursor(input),
  runDailyEnrichment: (input?: RunDailyEnrichmentInput) =>
    runDailyEnrichment(input),
  verifyAdapterHealth: (input?: VerifyAdapterHealthInput) =>
    verifyAdapterHealth(input),
};

export type FinanceActivities = typeof financeActivities;
