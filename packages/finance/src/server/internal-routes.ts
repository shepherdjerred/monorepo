import type { ConnectorRegistry } from "@shepherdjerred/finance/connectors/ports/registry.ts";
import { ConnectorAuthError } from "@shepherdjerred/finance/connectors/ports/types.ts";
import { reportError } from "@shepherdjerred/finance/observability.ts";
import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Counter } from "prom-client";
import {
  type GroomingRoutesDeps,
  registerGroomingRoutes,
} from "./grooming/routes.ts";
import {
  ConnectorSyncRequestSchema,
  parseOptionalJsonBody,
  verifyInternalBearerToken,
  PULL_SOURCES,
  type PullSource,
} from "./internal-routes-helpers.ts";
import type { SourceFailure } from "./ledger/connections.ts";
import { registerMonarchImportRoute } from "./monarch-import-route.ts";
import type { PrismaFinanceStore } from "./prisma-store.ts";

type InternalRouteState = {
  readonly store: PrismaFinanceStore;
  readonly connectorRegistry: ConnectorRegistry | undefined;
  readonly requestsTotal: Counter<"path" | "status">;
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

async function handleConnectorHealth(c: Context, state: InternalRouteState) {
  const sources = await state.store.listSources();
  state.requestsTotal.inc({
    path: "/internal/connectors/health",
    status: "200",
  });
  return c.json({ checkedAt: new Date().toISOString(), sources }, 200);
}

export type RegisterInternalRoutesDeps = GroomingRoutesDeps & {
  readonly connectorRegistry?: ConnectorRegistry | undefined;
  readonly internalToken: string | undefined;
};

export function registerInternalRoutes(
  app: Hono,
  deps: RegisterInternalRoutesDeps,
): void {
  const state: InternalRouteState = {
    store: deps.store,
    connectorRegistry: deps.connectorRegistry,
    requestsTotal: deps.requestsTotal,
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
  app.get("/internal/connectors/health", (c) =>
    handleConnectorHealth(c, state),
  );
  registerGroomingRoutes(app, deps);
  registerMonarchImportRoute(app, {
    store: deps.store,
    requestsTotal: deps.requestsTotal,
  });
}
