import { runEnrichmentPipeline } from "@shepherdjerred/finance/enrichment/pipeline.ts";
import type {
  CategoryOption,
  EnrichmentEmailInput,
} from "@shepherdjerred/finance/enrichment/types.ts";
import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Counter } from "prom-client";
import { z } from "zod";
import {
  classifyRowHealth,
  classifyRowSyncStatus,
  CONNECTOR_TIER_MAP,
  FINANCE_CONNECTOR_IDS,
  findMatchingConnectorRow,
  parseOptionalJsonBody,
  toEnrichmentTransaction,
  verifyInternalBearerToken,
  type FinanceConnectorId,
} from "./internal-routes-helpers.ts";
import { registerMonarchImportRoute } from "./monarch-import-route.ts";
import type { FinanceStore } from "./store.ts";

const ConnectorIdSchema = z.enum(FINANCE_CONNECTOR_IDS);

const ConnectorSyncRequestSchema = z.object({
  connectors: z.array(ConnectorIdSchema).optional(),
  forceFullSync: z.boolean().optional(),
  runId: z.string().min(1).optional(),
});

const MailboxIngestRequestSchema = z.object({
  previousCursor: z.number().int().nonnegative().optional(),
  nextCursor: z.number().int().nonnegative().optional(),
  events: z.array(
    z.object({
      eventSeq: z.number().int().nonnegative(),
      messageId: z.string().min(1),
      subject: z.string(),
      sender: z.string(),
      receivedAt: z.string(),
      financeRelevant: z.boolean(),
      excerptText: z.string().optional(),
      rawBody: z.string().optional(),
    }),
  ),
});

const DailyEnrichmentRequestSchema = z.object({
  sinceIso: z.string().optional(),
  connectorSyncRunId: z.string().optional(),
  mailboxCursor: z.number().int().nonnegative().optional(),
});

type InternalRouteState = {
  readonly store: FinanceStore;
  readonly requestsTotal: Counter<"path" | "status">;
  readonly ingestedEmailsById: Map<string, EnrichmentEmailInput>;
  lastVerifiedAt: string | null;
};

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

  const verification = await state.store.verifyAllAdapters();
  state.lastVerifiedAt = verification.verifiedAt;
  const syncStatus = await state.store.getSyncStatus();
  const rows = syncStatus.tiers.flatMap((tier) => tier.rows);
  const requestedConnectors = parsedBody.data.connectors ?? [
    ...FINANCE_CONNECTOR_IDS,
  ];

  const authFailures: FinanceConnectorId[] = [];
  const driftFailures: FinanceConnectorId[] = [];
  let totalTransactionsIngested = 0;
  let totalBalancesUpdated = 0;

  const results = requestedConnectors.map((connector) => {
    const row = findMatchingConnectorRow(connector, rows);
    const status = classifyRowSyncStatus(row);
    if (status === "auth_error") authFailures.push(connector);
    if (status === "drift_error") driftFailures.push(connector);

    const transactionsIngested = 0;
    const balancesUpdated =
      row !== undefined && status === "synced" ? Math.max(0, row.count) : 0;
    totalTransactionsIngested += transactionsIngested;
    totalBalancesUpdated += balancesUpdated;

    const detail =
      row?.logs[0] ??
      (row === undefined ? "Connector not configured" : undefined);

    return {
      connector,
      tier: CONNECTOR_TIER_MAP[connector],
      status,
      transactionsIngested,
      balancesUpdated,
      ...(detail === undefined ? {} : { detail }),
    };
  });

  state.requestsTotal.inc({ path: "/internal/connectors/sync", status: "200" });
  return c.json(
    {
      runId: parsedBody.data.runId ?? `sync-${crypto.randomUUID()}`,
      syncedAt: verification.verifiedAt,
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
      excerptText: event.excerptText ?? event.subject,
      ...(event.rawBody === undefined ? {} : { rawBody: event.rawBody }),
    });
    ingestedCount += 1;
  }

  state.requestsTotal.inc({ path: "/internal/mailbox/ingest", status: "200" });
  return c.json({ ingestedCount }, 200);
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
  readonly internalToken: string | undefined;
  readonly requestsTotal: Counter<"path" | "status">;
};

export function registerInternalRoutes(
  app: Hono,
  deps: RegisterInternalRoutesDeps,
): void {
  const state: InternalRouteState = {
    store: deps.store,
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
