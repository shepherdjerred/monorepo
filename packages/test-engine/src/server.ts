import path from "node:path";
import { reportServerError } from "@shepherdjerred/errors-config/server";
import {
  createConsoleServer,
  LOOPBACK_PROXIES,
  tailscaleIdentity,
  type ConsoleEnv,
  type ConsoleServer,
} from "@shepherdjerred/console-server";
import type { Hono } from "hono";
import type { PrismaClient } from "#generated/prisma/client.ts";
import type { TestEngineBootstrap } from "./config.ts";
import { createPrismaClient } from "./db.ts";
import {
  createIngestEvalHandler,
  createIngestGuards,
  createIngestRunHandler,
} from "./ingest.ts";
import { PrismaTestEngineRepository } from "./store/repository-prisma.ts";
import type { TestEngineRepository } from "./store/repository.ts";
import { pruneRetentionInPrisma } from "./retention/prisma.ts";
import {
  addRetentionMaintenanceRoute,
  type RetentionPruner,
} from "./retention/routes.ts";
import { appRouter } from "./router.ts";
import { addSummaryMaintenanceRoutes } from "./summaries/routes.ts";
import { createUploadWatch } from "./summaries/upload-watch.ts";

export type AppOptions = {
  /** A built client directory to serve; the API answers alone when unset. */
  readonly clientRoot?: string;
  /** Repository backing tRPC queries and run ingestion. */
  readonly repository: TestEngineRepository;
  /** `/readyz` answers 200 only while this resolves true (the database ping). */
  readonly ready: () => Promise<boolean>;
  /**
   * Bearer token every `/api/ingest/*` request must carry. `startServer`
   * always passes one. An explicit `undefined` accepts unauthenticated ingest
   * and is only for the in-memory fixture server and tests; the property is
   * required so dropping the wiring fails to compile.
   */
  readonly ingestToken: string | undefined;
  /** Optional runtime gate controlling ingest endpoints. */
  readonly ingestEnabled?: () => Promise<boolean>;
  /** Maximum concurrent `POST /api/ingest/run` operations; defaults to 4. */
  readonly maxConcurrentIngests?: number | undefined;
  /** Adds the token-guarded summary backfill and retention routes over this database. */
  readonly maintenanceDatabase?: PrismaClient;
  /** Optional retention handler override (defaults to `pruneRetentionInPrisma` when `maintenanceDatabase` is set). */
  readonly pruneRetention?: RetentionPruner;
  /** Port used when creating a full `ConsoleServer`; defaults to `0`. */
  readonly port?: number;
  /** Hostname used when creating a full `ConsoleServer`; defaults to `"0.0.0.0"`. */
  readonly hostname?: string;
};

/**
 * Builds the `ConsoleServer` for Test Engine with Tailscale identity,
 * `/healthz`, `/readyz`, `/metrics`, `secureHeaders()`, `POST /api/theme`,
 * `POST /api/ingest/run`, `POST /api/ingest/eval`, `POST /api/maintenance/retention`,
 * `/trpc`, and static client assets.
 */
export function createTestEngineServer({
  clientRoot,
  repository,
  ready,
  ingestToken,
  ingestEnabled,
  maxConcurrentIngests,
  maintenanceDatabase,
  pruneRetention,
  port = 0,
  hostname = "0.0.0.0",
}: AppOptions): ConsoleServer {
  const rawProxies = Bun.env["TRUSTED_PROXIES"];
  const trustedProxies: readonly string[] =
    rawProxies !== undefined && rawProxies.trim().length > 0
      ? rawProxies
          .split(",")
          .map((entry) => entry.trim())
          .filter((entry) => entry.length > 0)
      : LOOPBACK_PROXIES;
  return createConsoleServer({
    name: "test-engine",
    port,
    hostname,
    idleTimeout: 120,
    onError: reportServerError,
    identity: [tailscaleIdentity({ trustedProxies })],
    health: { ready: { database: ready } },
    ...(clientRoot === undefined ? {} : { staticDir: clientRoot }),
    trpc: {
      router: appRouter,
      createContext: () => ({ repository }),
    },
    routes: (app) => {
      const uploads = createUploadWatch();
      app.use("/api/ingest/*", async (context, next) => {
        if (ingestEnabled !== undefined && !(await ingestEnabled())) {
          return context.text("Ingest temporarily disabled", 503);
        }
        return next();
      });
      app.use("/api/ingest/*", ...createIngestGuards(ingestToken));
      app.post(
        "/api/ingest/run",
        createIngestRunHandler({
          repository,
          maxConcurrentIngests,
          onFinished: uploads.record,
        }),
      );
      app.post("/api/ingest/eval", createIngestEvalHandler({ repository }));
      const resolvedPruner: RetentionPruner | undefined =
        pruneRetention ??
        (maintenanceDatabase === undefined
          ? undefined
          : (input) => pruneRetentionInPrisma(maintenanceDatabase, input));
      if (maintenanceDatabase !== undefined || resolvedPruner !== undefined) {
        app.use("/api/maintenance/*", ...createIngestGuards(ingestToken));
      }
      if (resolvedPruner !== undefined) {
        addRetentionMaintenanceRoute(app, resolvedPruner);
      }
      if (maintenanceDatabase !== undefined) {
        addSummaryMaintenanceRoutes(app, maintenanceDatabase, uploads);
      }
    },
  });
}

/**
 * The console's HTTP surface: `/healthz`, `/readyz`, `/metrics`,
 * `POST /api/ingest/run`, `POST /api/ingest/eval`, `/trpc`, and the built client.
 */
export function createApp(options: AppOptions): Hono<ConsoleEnv> {
  return createTestEngineServer(options).app;
}

export function startServer(
  port: number,
  hostname: string,
  bootstrap: Pick<
    TestEngineBootstrap,
    "DATABASE_URL" | "TEST_ENGINE_INGEST_TOKEN"
  >,
  ingestEnabled?: () => Promise<boolean>,
) {
  const prisma = createPrismaClient(bootstrap.DATABASE_URL);
  const repository = new PrismaTestEngineRepository(prisma);
  const ready = async () => {
    await prisma.$queryRaw`SELECT 1`;
    return true;
  };

  const envClientRoot = Bun.env["TEST_ENGINE_CLIENT_ROOT"]?.trim();
  const consoleServer = createTestEngineServer({
    clientRoot:
      envClientRoot !== undefined && envClientRoot.length > 0
        ? envClientRoot
        : path.resolve(import.meta.dir, "../dist/client"),
    repository,
    ready,
    ingestToken: bootstrap.TEST_ENGINE_INGEST_TOKEN,
    maintenanceDatabase: prisma,
    ...(ingestEnabled === undefined ? {} : { ingestEnabled }),
    port,
    hostname,
  });
  const server = consoleServer.start({ handleSignals: false });
  console.warn(`test-engine listening on :${String(server.port)}`);
  return {
    server,
    close: async () => {
      await consoleServer.stop();
      await prisma.$disconnect();
    },
  };
}
