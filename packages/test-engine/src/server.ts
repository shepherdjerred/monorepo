import { reportServerError } from "@shepherdjerred/bugsink-config/server";
import {
  createConsoleServer,
  LOOPBACK_PROXIES,
  tailscaleIdentity,
  type ConsoleEnv,
  type ConsoleServer,
} from "@shepherdjerred/console-server";
import type { Hono } from "hono";
import type { TestEngineBootstrap } from "./config.ts";
import { createPrismaClient } from "./db.ts";
import { createIngestEvalHandler, createIngestRunHandler } from "./ingest.ts";
import { InMemoryTestEngineRepository } from "./repository-memory.ts";
import { PrismaTestEngineRepository } from "./repository-prisma.ts";
import type { TestEngineRepository } from "./repository.ts";
import { appRouter } from "./router.ts";

export type AppOptions = {
  /** A built client directory to serve; the API answers alone when unset. */
  readonly clientRoot?: string;
  /** Repository backing tRPC queries and run ingestion. */
  readonly repository?: TestEngineRepository;
  /** Optional Bearer token required by `POST /api/ingest/run` and `POST /api/ingest/eval`. */
  readonly ingestToken?: string | undefined;
  /** Optional runtime gate controlling ingest endpoints. */
  readonly ingestEnabled?: () => Promise<boolean>;
  /** Port used when creating a full `ConsoleServer`; defaults to `0`. */
  readonly port?: number;
  /** Hostname used when creating a full `ConsoleServer`; defaults to `"0.0.0.0"`. */
  readonly hostname?: string;
};

/**
 * Builds the `ConsoleServer` for Test Engine with Tailscale identity,
 * `/healthz`, `/readyz`, `/metrics`, `secureHeaders()`, `POST /api/theme`,
 * `POST /api/ingest/run`, `POST /api/ingest/eval`, `/trpc`, and static client assets.
 */
export function createTestEngineServer({
  clientRoot,
  repository = new InMemoryTestEngineRepository(),
  ingestToken,
  ingestEnabled,
  port = 0,
  hostname = "0.0.0.0",
}: AppOptions = {}): ConsoleServer {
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
    ...(clientRoot === undefined ? {} : { staticDir: clientRoot }),
    trpc: {
      router: appRouter,
      createContext: () => ({ repository }),
    },
    routes: (app) => {
      app.use("/api/ingest/*", async (context, next) => {
        if (ingestEnabled !== undefined && !(await ingestEnabled())) {
          return context.text("Ingest temporarily disabled", 503);
        }
        return next();
      });
      app.post(
        "/api/ingest/run",
        createIngestRunHandler({ repository, ingestToken }),
      );
      app.post(
        "/api/ingest/eval",
        createIngestEvalHandler({ repository, ingestToken }),
      );
    },
  });
}

/**
 * The console's HTTP surface: `/healthz`, `/readyz`, `/metrics`,
 * `POST /api/ingest/run`, `POST /api/ingest/eval`, `/trpc`, and the built client.
 */
export function createApp(options: AppOptions = {}): Hono<ConsoleEnv> {
  return createTestEngineServer(options).app;
}

export function startServer(
  port: number,
  hostname: string,
  bootstrap?: Pick<
    TestEngineBootstrap,
    "DATABASE_URL" | "TEST_ENGINE_INGEST_TOKEN"
  >,
  ingestEnabled?: () => Promise<boolean>,
) {
  const databaseUrl = bootstrap?.DATABASE_URL ?? Bun.env["DATABASE_URL"];
  const ingestToken =
    bootstrap?.TEST_ENGINE_INGEST_TOKEN ?? Bun.env["TEST_ENGINE_INGEST_TOKEN"];
  const prisma =
    databaseUrl !== undefined && databaseUrl.length > 0
      ? createPrismaClient(databaseUrl)
      : undefined;
  const repository: TestEngineRepository =
    prisma === undefined
      ? new InMemoryTestEngineRepository()
      : new PrismaTestEngineRepository(prisma);

  const consoleServer = createTestEngineServer({
    clientRoot: "./dist/client",
    repository,
    ingestToken,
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
      if (prisma !== undefined) {
        await prisma.$disconnect();
      }
    },
  };
}
