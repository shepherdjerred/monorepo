import type { ConnectorRegistry } from "@shepherdjerred/finance/connectors/ports/registry.ts";
import { ConnectorAuthError } from "@shepherdjerred/finance/connectors/ports/types.ts";
import { runEnrichmentPipeline } from "@shepherdjerred/finance/enrichment/pipeline.ts";
import type {
  CategoryOption,
  EnrichmentEmailInput,
} from "@shepherdjerred/finance/enrichment/types.ts";
import { reportError } from "@shepherdjerred/finance/observability.ts";
import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Counter } from "prom-client";
import {
  ConnectorSyncRequestSchema,
  DailyEnrichmentRequestSchema,
  MailboxIngestRequestSchema,
  parseOptionalJsonBody,
  toEnrichmentTransaction,
  verifyInternalBearerToken,
  PULL_SOURCES,
  type PullSource,
} from "./internal-routes-helpers.ts";
import type { SourceFailure } from "./ledger/connections.ts";
import { registerMonarchImportRoute } from "./monarch-import-route.ts";
import type { FinanceStore } from "./store.ts";

type InternalRouteState = {
  readonly store: FinanceStore;
  readonly connectorRegistry: ConnectorRegistry | undefined;
  readonly requestsTotal: Counter<"path" | "status">;
  readonly ingestedEmailsById: Map<string, EnrichmentEmailInput>;
};

type SourceSyncResult = {
  readonly connector: PullSource;
  readonly status: "synced" | "not_configured" | SourceFailure["kind"];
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

async function syncSource(
  connector: PullSource,
  forceFullSync: boolean,
  state: InternalRouteState,
): Promise<SourceSyncResult> {
  const nothing = { connector, transactionsIngested: 0, balancesUpdated: 0 };
  const adapter = state.connectorRegistry?.findSyncProvider(connector);
  if (adapter === undefined) return { ...nothing, status: "not_configured" };

  try {
    const result = await adapter.syncAccountsAndTransactions({
      startDate: syncStartDate(new Date(), forceFullSync),
    });
    const ingested = await state.store.ingestConnectorSyncResult(
      connector,
      result,
    );
    const notes = [
      ...result.driftSignals.map((signal) => signal.message),
      ...result.warnings,
    ];
    return {
      connector,
      status: "synced",
      transactionsIngested: ingested.transactionsIngested,
      balancesUpdated: ingested.balancesUpdated,
      ...(notes.length === 0 ? {} : { detail: notes.join("; ") }),
    };
  } catch (error) {
    const kind =
      error instanceof ConnectorAuthError ? "needs_login" : "failing";
    const message = error instanceof Error ? error.message : String(error);
    reportError(error);
    await state.store.recordSourceFailure(connector, { kind, message });
    return { ...nothing, status: kind, detail: message };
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

  const results: SourceSyncResult[] = [];
  for (const connector of parsedBody.data.connectors ?? PULL_SOURCES) {
    results.push(
      await syncSource(
        connector,
        parsedBody.data.forceFullSync === true,
        state,
      ),
    );
  }

  state.requestsTotal.inc({ path: "/internal/connectors/sync", status: "200" });
  return c.json(
    {
      runId: parsedBody.data.runId ?? `sync-${crypto.randomUUID()}`,
      syncedAt: new Date().toISOString(),
      results,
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
  const sources = await state.store.listSources();
  state.requestsTotal.inc({
    path: "/internal/connectors/health",
    status: "200",
  });
  return c.json({ checkedAt: new Date().toISOString(), sources }, 200);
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
