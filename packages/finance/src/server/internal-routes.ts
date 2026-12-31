import type { ConnectorRegistry } from "@shepherdjerred/finance/connectors/ports/registry.ts";
import {
  ConnectorAuthError,
  ConnectorDriftError,
} from "@shepherdjerred/finance/connectors/ports/types.ts";
import { runEnrichmentPipeline } from "@shepherdjerred/finance/enrichment/pipeline.ts";
import type {
  CategoryOption,
  EnrichmentEmailInput,
} from "@shepherdjerred/finance/enrichment/types.ts";
import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Counter } from "prom-client";
import {
  classifyRowHealth,
  CONNECTOR_TIER_MAP,
  ConnectorSyncRequestSchema,
  DailyEnrichmentRequestSchema,
  FINANCE_CONNECTOR_IDS,
  findMatchingConnectorRow,
  MailboxIngestRequestSchema,
  parseOptionalJsonBody,
  toEnrichmentTransaction,
  verifyInternalBearerToken,
  type FinanceConnectorId,
} from "./internal-routes-helpers.ts";
import { registerMonarchImportRoute } from "./monarch-import-route.ts";
import type { FinanceStore } from "./store.ts";

type InternalRouteState = {
  readonly store: FinanceStore;
  readonly connectorRegistry: ConnectorRegistry | undefined;
  readonly requestsTotal: Counter<"path" | "status">;
  readonly ingestedEmailsById: Map<string, EnrichmentEmailInput>;
  lastVerifiedAt: string | null;
};

type ConnectorSyncItemResult = {
  readonly connector: FinanceConnectorId;
  readonly tier: 1 | 2 | 3 | 4;
  readonly status: "synced" | "skipped" | "auth_error" | "drift_error";
  readonly transactionsIngested: number;
  readonly balancesUpdated: number;
  readonly detail?: string;
};

/** Late postings and corrections arrive within weeks; sources keep 90 days. */
const ROUTINE_SYNC_DAYS = 45;
const FULL_SYNC_DAYS = 89;

/** Sources return balances alone unless they are given a start date. */
function syncStartDate(now: Date, full: boolean): string {
  const days = full ? FULL_SYNC_DAYS : ROUTINE_SYNC_DAYS;
  return new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10);
}

async function runSingleConnectorSync(
  connector: FinanceConnectorId,
  forceFullSync: boolean,
  state: InternalRouteState,
): Promise<ConnectorSyncItemResult> {
  const tier = CONNECTOR_TIER_MAP[connector];
  const adapter = state.connectorRegistry?.findSyncProvider(connector);
  if (adapter === undefined) {
    return {
      connector,
      tier,
      status: "skipped",
      transactionsIngested: 0,
      balancesUpdated: 0,
      detail: "Connector adapter not configured",
    };
  }

  try {
    const syncResult = await adapter.syncAccountsAndTransactions({
      startDate: syncStartDate(new Date(), forceFullSync),
    });
    const ingested = await state.store.ingestConnectorSyncResult(
      connector,
      syncResult,
    );
    state.lastVerifiedAt = ingested.syncedAt;
    return {
      connector,
      tier,
      status: "synced",
      transactionsIngested: ingested.transactionsIngested,
      balancesUpdated: ingested.balancesUpdated,
    };
  } catch (error) {
    if (error instanceof ConnectorAuthError) {
      return {
        connector,
        tier,
        status: "auth_error",
        transactionsIngested: 0,
        balancesUpdated: 0,
        detail: error.message,
      };
    }
    if (error instanceof ConnectorDriftError) {
      return {
        connector,
        tier,
        status: "drift_error",
        transactionsIngested: 0,
        balancesUpdated: 0,
        detail: error.message,
      };
    }
    return {
      connector,
      tier,
      status: "skipped",
      transactionsIngested: 0,
      balancesUpdated: 0,
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}

async function handleConnectorSync(c: Context, state: InternalRouteState) {
  const parsedJson = parseOptionalJsonBody(await c.req.text());
  if (!parsedJson.ok) {
    state.requestsTotal.inc({
      path: "/internal/connectors/sync",
      status: "400",
    });
    return c.json({ error: "Invalid JSON payload" }, 400);
  }
  const parsedBody = ConnectorSyncRequestSchema.safeParse(parsedJson.data);
  if (!parsedBody.success) {
    state.requestsTotal.inc({
      path: "/internal/connectors/sync",
      status: "400",
    });
    return c.json(
      { error: "Validation failed", issues: parsedBody.error.issues },
      400,
    );
  }

  const requestedConnectors = parsedBody.data.connectors ?? [
    ...FINANCE_CONNECTOR_IDS,
  ];
  const forceFullSync = parsedBody.data.forceFullSync === true;

  const authFailures: FinanceConnectorId[] = [];
  const driftFailures: FinanceConnectorId[] = [];
  let totalTransactionsIngested = 0;
  let totalBalancesUpdated = 0;
  const results: ConnectorSyncItemResult[] = [];

  for (const connector of requestedConnectors) {
    const item = await runSingleConnectorSync(connector, forceFullSync, state);
    if (item.status === "auth_error") authFailures.push(connector);
    if (item.status === "drift_error") driftFailures.push(connector);
    totalTransactionsIngested += item.transactionsIngested;
    totalBalancesUpdated += item.balancesUpdated;
    results.push(item);
  }

  state.requestsTotal.inc({ path: "/internal/connectors/sync", status: "200" });
  return c.json(
    {
      runId: parsedBody.data.runId ?? `sync-${crypto.randomUUID()}`,
      syncedAt: state.lastVerifiedAt ?? new Date().toISOString(),
      results,
      totalTransactionsIngested,
      totalBalancesUpdated,
      authFailures,
      driftFailures,
    },
    200,
  );
}

async function handleMailboxIngest(c: Context, state: InternalRouteState) {
  const parsedJson = parseOptionalJsonBody(await c.req.text());
  if (!parsedJson.ok) {
    state.requestsTotal.inc({
      path: "/internal/mailbox/ingest",
      status: "400",
    });
    return c.json({ error: "Invalid JSON payload" }, 400);
  }
  const parsedBody = MailboxIngestRequestSchema.safeParse(parsedJson.data);
  if (!parsedBody.success) {
    state.requestsTotal.inc({
      path: "/internal/mailbox/ingest",
      status: "400",
    });
    return c.json(
      { error: "Validation failed", issues: parsedBody.error.issues },
      400,
    );
  }

  let ingestedCount = 0;
  for (const event of parsedBody.data.events) {
    if (
      !event.financeRelevant ||
      state.ingestedEmailsById.has(event.messageId)
    ) {
      continue;
    }
    state.ingestedEmailsById.set(event.messageId, {
      id: event.messageId,
      subject: event.subject,
      fromAddress: event.sender,
      receivedAt: event.receivedAt,
      excerptText: event.excerptText ?? "",
      ...(event.rawBody === undefined ? {} : { rawBody: event.rawBody }),
    });
    ingestedCount += 1;
  }

  if (parsedBody.data.nextCursor !== undefined) {
    await state.store.setMailboxCursor(parsedBody.data.nextCursor);
  }

  state.requestsTotal.inc({ path: "/internal/mailbox/ingest", status: "200" });
  return c.json({ ingestedCount }, 200);
}

async function handleMailboxCursor(c: Context, state: InternalRouteState) {
  const cursor = await state.store.getMailboxCursor();
  state.requestsTotal.inc({ path: "/internal/mailbox/cursor", status: "200" });
  return c.json({ cursor }, 200);
}

async function handleDailyEnrichment(c: Context, state: InternalRouteState) {
  const parsedJson = parseOptionalJsonBody(await c.req.text());
  if (!parsedJson.ok) {
    state.requestsTotal.inc({
      path: "/internal/enrichment/daily",
      status: "400",
    });
    return c.json({ error: "Invalid JSON payload" }, 400);
  }
  const parsedBody = DailyEnrichmentRequestSchema.safeParse(parsedJson.data);
  if (!parsedBody.success) {
    state.requestsTotal.inc({
      path: "/internal/enrichment/daily",
      status: "400",
    });
    return c.json(
      { error: "Validation failed", issues: parsedBody.error.issues },
      400,
    );
  }

  const [pendingResult, accountsResult, rulesResult] = await Promise.all([
    state.store.listTransactions({ status: "review" }),
    state.store.listAccounts(),
    state.store.listRules(),
  ]);

  const accountNameById = new Map<string, string>(
    accountsResult.accounts.map((acct) => [acct.id, acct.name]),
  );
  const enrichmentTransactions = pendingResult.transactions.map((tx) =>
    toEnrichmentTransaction(tx, accountNameById),
  );
  const categories: CategoryOption[] = pendingResult.categories.map(
    (name, idx) => ({ id: `cat-${String(idx + 1)}`, name, type: "expense" }),
  );

  const pipelineResult = await runEnrichmentPipeline({
    transactions: enrichmentTransactions,
    emails: [...state.ingestedEmailsById.values()],
    hintsText: rulesResult.hintsText,
    categories,
  });

  await state.store.applyEnrichmentProposals(pipelineResult.proposals);

  const uncategorizedRemaining = pipelineResult.proposals.filter(
    (proposal) => proposal.proposedCategory === undefined,
  ).length;

  state.requestsTotal.inc({
    path: "/internal/enrichment/daily",
    status: "200",
  });
  return c.json(
    {
      enrichedAt: new Date().toISOString(),
      transactionsProcessed: pipelineResult.summary.totalTransactions,
      tier1Categorized: pipelineResult.summary.byTier[1],
      tier2Categorized: pipelineResult.summary.byTier[2],
      tier3Categorized: pipelineResult.summary.byTier[3],
      uncategorizedRemaining,
    },
    200,
  );
}

async function handleConnectorHealth(c: Context, state: InternalRouteState) {
  const syncStatus = await state.store.getSyncStatus();
  const rows = syncStatus.tiers.flatMap((tier) => tier.rows);
  const checkedAt = new Date().toISOString();

  const adapters = FINANCE_CONNECTOR_IDS.map((connector) => {
    const row = findMatchingConnectorRow(connector, rows);
    const { healthy, status } = classifyRowHealth(row);
    const lastSuccessAt =
      row !== undefined && healthy ? (state.lastVerifiedAt ?? checkedAt) : null;
    const detail =
      row?.logs[0] ?? (row === undefined ? "Not configured" : undefined);

    return {
      connector,
      tier: CONNECTOR_TIER_MAP[connector],
      healthy,
      status,
      lastSuccessAt,
      ...(detail === undefined ? {} : { detail }),
    };
  });

  state.requestsTotal.inc({
    path: "/internal/connectors/health",
    status: "200",
  });
  return c.json({ checkedAt, adapters }, 200);
}

export type RegisterInternalRoutesDeps = {
  readonly store: FinanceStore;
  readonly connectorRegistry?: ConnectorRegistry | undefined;
  readonly internalToken: string | undefined;
  readonly requestsTotal: Counter<"path" | "status">;
};

export function registerInternalRoutes(
  app: Hono,
  deps: RegisterInternalRoutesDeps,
): void {
  const state: InternalRouteState = {
    store: deps.store,
    connectorRegistry: deps.connectorRegistry,
    requestsTotal: deps.requestsTotal,
    ingestedEmailsById: new Map<string, EnrichmentEmailInput>(),
    lastVerifiedAt: null,
  };

  app.use("/internal/*", async (c, next) => {
    if (
      !verifyInternalBearerToken(
        deps.internalToken,
        c.req.header("authorization"),
      )
    ) {
      deps.requestsTotal.inc({ path: c.req.path, status: "401" });
      return c.json(
        {
          errorCode: "AUTH_EXPIRED",
          message: "Valid internal bearer token required",
        },
        401,
      );
    }
    await next();
    return;
  });

  app.post(
    "/internal/connectors/sync",
    bodyLimit({ maxSize: 64 * 1024 }),
    (c) => handleConnectorSync(c, state),
  );
  app.post(
    "/internal/mailbox/ingest",
    bodyLimit({ maxSize: 1024 * 1024 }),
    (c) => handleMailboxIngest(c, state),
  );
  app.get("/internal/mailbox/cursor", (c) => handleMailboxCursor(c, state));
  app.post(
    "/internal/enrichment/daily",
    bodyLimit({ maxSize: 64 * 1024 }),
    (c) => handleDailyEnrichment(c, state),
  );
  app.get("/internal/connectors/health", (c) =>
    handleConnectorHealth(c, state),
  );
  registerMonarchImportRoute(app, {
    store: deps.store,
    requestsTotal: deps.requestsTotal,
  });
}
