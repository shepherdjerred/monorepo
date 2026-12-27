export const CONNECTOR_AUTH_ERROR_TYPE = "ConnectorAuthError";
export const CONNECTOR_DRIFT_ERROR_TYPE = "ConnectorDriftError";

export const FINANCE_NON_RETRYABLE_ERROR_TYPES = [
  CONNECTOR_AUTH_ERROR_TYPE,
  CONNECTOR_DRIFT_ERROR_TYPE,
] as const;

export const FINANCE_CONNECTOR_IDS = [
  "simplefin",
  "snaptrade",
  "teller",
  "robinhood-gold",
  "costco-graphql",
  "fidelity-netbenefits",
  "yahoo-eod",
] as const;

export type FinanceConnectorId = (typeof FINANCE_CONNECTOR_IDS)[number];

export type ConnectorTier = 1 | 2 | 3 | 4;

export type TriggerConnectorSyncInput = {
  readonly connectors?: readonly FinanceConnectorId[];
  readonly forceFullSync?: boolean;
  readonly runId?: string;
};

export type ConnectorSyncItemResult = {
  readonly connector: FinanceConnectorId;
  readonly tier: ConnectorTier;
  readonly status: "synced" | "skipped" | "auth_error" | "drift_error";
  readonly transactionsIngested: number;
  readonly balancesUpdated: number;
  readonly detail?: string | undefined;
};

export type TriggerConnectorSyncResult = {
  readonly runId: string;
  readonly syncedAt: string;
  readonly results: readonly ConnectorSyncItemResult[];
  readonly totalTransactionsIngested: number;
  readonly totalBalancesUpdated: number;
  readonly authFailures: readonly FinanceConnectorId[];
  readonly driftFailures: readonly FinanceConnectorId[];
};

export type PollMailboxSinceCursorInput = {
  readonly cursorEventSeq?: number;
  readonly limit?: number;
};

export type PollMailboxSinceCursorResult = {
  readonly previousCursor: number;
  readonly nextCursor: number;
  readonly messagesFetched: number;
  readonly financeRelevantCount: number;
  readonly ingestedCount: number;
  readonly hasMore: boolean;
};

export type RunDailyEnrichmentInput = {
  readonly sinceIso?: string;
  readonly connectorSyncRunId?: string;
  readonly mailboxCursor?: number;
};

export type RunDailyEnrichmentResult = {
  readonly enrichedAt: string;
  readonly transactionsProcessed: number;
  readonly tier1Categorized: number;
  readonly tier2Categorized: number;
  readonly tier3Categorized: number;
  readonly uncategorizedRemaining: number;
};

export type AdapterHealthState =
  | "ok"
  | "auth_expired"
  | "drift_detected"
  | "stale"
  | "error";

export type AdapterHealthStatus = {
  readonly connector: FinanceConnectorId;
  readonly tier: ConnectorTier;
  readonly healthy: boolean;
  readonly status: AdapterHealthState;
  readonly lastSuccessAt: string | null;
  readonly detail?: string | undefined;
};

export type VerifyAdapterHealthInput = {
  readonly syncResult?: TriggerConnectorSyncResult;
};

export type VerifyAdapterHealthResult = {
  readonly checkedAt: string;
  readonly overallStatus: "healthy" | "degraded" | "action_required";
  readonly adapters: readonly AdapterHealthStatus[];
  readonly summaryMarkdown: string;
};

export type FinanceDailyPipelineInput = {
  readonly connectors?: readonly FinanceConnectorId[];
  readonly forceFullSync?: boolean;
  readonly initialMailboxCursor?: number;
};

export type FinanceDailyPipelineResult = {
  readonly startedAt: string;
  readonly completedAt: string;
  readonly sync: TriggerConnectorSyncResult;
  readonly mailbox: PollMailboxSinceCursorResult;
  readonly enrichment: RunDailyEnrichmentResult;
  readonly health: VerifyAdapterHealthResult;
};

export type MailboxSafetySweepInput = {
  readonly cursorEventSeq?: number;
  readonly maxBatches?: number;
  readonly batchLimit?: number;
};

export type MailboxSafetySweepResult = {
  readonly startedAt: string;
  readonly completedAt: string;
  readonly batchesProcessed: number;
  readonly initialCursor: number;
  readonly finalCursor: number;
  readonly totalMessagesFetched: number;
  readonly totalFinanceRelevant: number;
  readonly totalIngested: number;
  readonly enrichmentTriggered: boolean;
};
