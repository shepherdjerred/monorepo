import path from "node:path";
import type { LlmCategorizerRun } from "@shepherdjerred/finance/enrichment/llm/categorizer.ts";
import type { ConnectorRegistry } from "@shepherdjerred/finance/connectors/ports/registry.ts";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { Counter, Gauge, Registry } from "prom-client";
import { reportError } from "./observability.ts";
import { registerInternalRoutes } from "./server/internal-routes.ts";
import { DOCUMENT_IMPORT_MAX_BYTES } from "./server/documents/router.ts";
import { appRouter } from "./server/router.ts";
import { createDemoFinanceStore, type FinanceStore } from "./server/store.ts";
import type { SourceHealth } from "./server/types.ts";
import {
  parseWalletFeedPayload,
  verifyWalletFeedSignature,
} from "./server/webhooks/walletfeed.ts";

export type ServerHandle = {
  readonly handle: (request: Request) => Promise<Response>;
  readonly register: Registry;
  readonly app: Hono;
  readonly store: FinanceStore;
};

export type CreateHandlerOptions = {
  readonly isReady?: () => boolean;
  readonly store?: FinanceStore;
  readonly connectorRegistry?: ConnectorRegistry;
  readonly clientRoot?: string;
  readonly walletFeedSecret?: string;
  readonly internalToken?: string;
  /** Starts a model run for grooming; its metrics go to the given registry. */
  readonly startModelRun?: (register: Registry) => Promise<LlmCategorizerRun>;
};

const SPA_ROUTES = new Set([
  "/",
  "/transactions",
  "/cashflow",
  "/budgets",
  "/recurring",
  "/sync",
]);

/**
 * Answers kubelet liveness/readiness probes, Prometheus scrapes, tRPC API,
 * WalletFeed HMAC webhook ingestion, and the built Concept A v3 SPA.
 */
export function createHandler(
  isReadyOrOptions: (() => boolean) | CreateHandlerOptions = () => true,
): ServerHandle {
  const options: CreateHandlerOptions =
    typeof isReadyOrOptions === "function"
      ? { isReady: isReadyOrOptions }
      : isReadyOrOptions;

  const isReady = options.isReady ?? (() => true);
  const store = options.store ?? createDemoFinanceStore();
  const clientRoot = options.clientRoot ?? path.resolve("dist/client");
  const walletFeedSecret =
    options.walletFeedSecret ?? Bun.env["WALLETFEED_HMAC_SECRET"];
  const internalToken =
    options.internalToken ?? Bun.env["FINANCE_INTERNAL_TOKEN"];

  const register = new Registry();
  register.setDefaultLabels({ service: "finance" });
  const requestsTotal = new Counter({
    name: "finance_http_requests_total",
    help: "Total HTTP requests served by finance",
    labelNames: ["path", "status"] as const,
    registers: [register],
  });

  const sourceStatus = new Gauge({
    name: "finance_source_status",
    help: "1 for the current status of each finance data source",
    labelNames: ["provider", "source", "status"] as const,
    registers: [register],
    async collect() {
      sourceStatus.reset();
      let sources: readonly SourceHealth[];
      try {
        sources = await store.listSources();
      } catch (error) {
        // The other metrics still answer; an alert covers this one missing.
        reportError(error);
        return;
      }
      for (const source of sources) {
        sourceStatus.set(
          {
            provider: source.provider,
            source: source.name,
            status: source.status,
          },
          1,
        );
      }
    },
  });

  const app = new Hono();

  app.get("/healthz", (c) => {
    requestsTotal.inc({ path: "/healthz", status: "200" });
    return c.text("ok");
  });

  app.get("/readyz", (c) => {
    const ready = isReady();
    requestsTotal.inc({ path: "/readyz", status: ready ? "200" : "503" });
    return c.text(ready ? "ok" : "not ready", ready ? 200 : 503);
  });

  app.get("/metrics", async () => {
    const metrics = await register.metrics();
    return new Response(metrics, {
      headers: { "content-type": register.contentType },
    });
  });

  const serveTrpc = async (request: Request) => {
    const response = await fetchRequestHandler({
      endpoint: "/trpc",
      req: request,
      router: appRouter,
      createContext: () => ({ store }),
    });
    requestsTotal.inc({ path: "/trpc", status: String(response.status) });
    return response;
  };
  app.post(
    "/trpc/documents.import",
    bodyLimit({ maxSize: DOCUMENT_IMPORT_MAX_BYTES }),
    (c) => serveTrpc(c.req.raw),
  );
  app.use("/trpc/*", bodyLimit({ maxSize: 256 * 1024 }));
  app.all("/trpc/*", (c) => serveTrpc(c.req.raw));

  app.post(
    "/api/ingest/walletfeed",
    bodyLimit({ maxSize: 64 * 1024 }),
    async (c) => {
      if (walletFeedSecret === undefined || walletFeedSecret.length === 0) {
        requestsTotal.inc({ path: "/api/ingest/walletfeed", status: "503" });
        return c.json({ error: "WalletFeed HMAC secret not configured" }, 503);
      }
      const rawBody = await c.req.text();
      const verified = verifyWalletFeedSignature({
        secret: walletFeedSecret,
        rawBody,
        headers: {
          webhookId: c.req.header("webhook-id"),
          webhookTimestamp: c.req.header("webhook-timestamp"),
          webhookSignature: c.req.header("webhook-signature"),
          legacySignature: c.req.header("x-walletfeed-signature"),
        },
      });
      if (!verified) {
        requestsTotal.inc({ path: "/api/ingest/walletfeed", status: "401" });
        return c.json({ error: "Invalid HMAC signature" }, 401);
      }
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(rawBody);
      } catch {
        requestsTotal.inc({ path: "/api/ingest/walletfeed", status: "400" });
        return c.json({ error: "Invalid JSON payload" }, 400);
      }
      const result = parseWalletFeedPayload(parsedJson);
      if (result.kind === "invalid") {
        requestsTotal.inc({ path: "/api/ingest/walletfeed", status: "400" });
        return c.json(
          { error: "Validation failed", issues: result.issues },
          400,
        );
      }
      if (result.kind === "ignored") {
        requestsTotal.inc({ path: "/api/ingest/walletfeed", status: "200" });
        return c.json(
          { accepted: true, ignored: true, eventType: result.eventType },
          200,
        );
      }
      const ingested = await store.ingestWalletFeed(result.event);
      requestsTotal.inc({ path: "/api/ingest/walletfeed", status: "202" });
      return c.json(ingested, 202);
    },
  );

  const { startModelRun } = options;
  registerInternalRoutes(app, {
    store,
    startModelRun:
      startModelRun === undefined ? undefined : () => startModelRun(register),
    connectorRegistry: options.connectorRegistry,
    internalToken,
    requestsTotal,
  });

  app.get("/assets/:name", async (c) => {
    const name = c.req.param("name");
    if (name === "." || name === ".." || !/^[\w.-]+$/u.test(name)) {
      return c.notFound();
    }
    const file = Bun.file(path.resolve(clientRoot, "assets", name));
    if (!(await file.exists())) {
      return c.notFound();
    }
    c.header("Cache-Control", "public, max-age=31536000, immutable");
    return c.body(file);
  });

  app.get("*", async (c) => {
    const pathname = new URL(c.req.url).pathname;
    if (SPA_ROUTES.has(pathname)) {
      const indexFile = Bun.file(path.resolve(clientRoot, "index.html"));
      if (await indexFile.exists()) {
        requestsTotal.inc({ path: "spa", status: "200" });
        return c.html(await indexFile.text());
      }
    }
    requestsTotal.inc({ path: "other", status: "404" });
    return c.text("not found", 404);
  });

  const handle = async (request: Request): Promise<Response> =>
    app.fetch(request);

  return { handle, register, app, store };
}

export function startServer(
  port: number,
  hostname: string,
  isReadyOrOptions?: (() => boolean) | CreateHandlerOptions,
) {
  const { handle } = createHandler(isReadyOrOptions);
  // A grooming batch waits on the model for minutes; the caller has a timeout.
  const server = Bun.serve({ port, hostname, fetch: handle, idleTimeout: 0 });
  console.warn(`finance listening on :${String(server.port)}`);
  return server;
}
