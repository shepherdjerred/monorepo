import { serveStatic } from "@hono/bun";
import { reportServerError } from "@shepherdjerred/bugsink-config/server";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { Hono } from "hono";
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
};

/**
 * The console's HTTP surface: `/healthz` for the kubelet and image smoke run,
 * `POST /api/ingest/run` and `POST /api/ingest/eval` for CI/eval ingestion,
 * `/trpc` for every first-party caller, and the built client.
 */
export function createApp({
  clientRoot,
  repository = new InMemoryTestEngineRepository(),
  ingestToken,
  ingestEnabled,
}: AppOptions = {}): Hono {
  const app = new Hono();
  app.onError((error, context) => {
    reportServerError(error);
    console.error("test-engine request failed:", error);
    return context.text("Internal Server Error", 500);
  });
  app.get("/healthz", (context) => context.text("ok"));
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
  app.all("/trpc/*", (context) =>
    fetchRequestHandler({
      endpoint: "/trpc",
      req: context.req.raw,
      router: appRouter,
      createContext: () => ({ repository }),
    }),
  );
  if (clientRoot !== undefined) {
    app.use("/assets/*", serveStatic({ root: clientRoot }));
    app.get("*", serveStatic({ root: clientRoot, path: "index.html" }));
  }
  return app;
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

  const app = createApp({
    clientRoot: "./dist/client",
    repository,
    ingestToken,
    ...(ingestEnabled === undefined ? {} : { ingestEnabled }),
  });
  const server = Bun.serve({
    port,
    hostname,
    idleTimeout: 120,
    fetch: app.fetch,
  });
  console.warn(`test-engine listening on :${String(server.port)}`);
  return {
    server,
    close: async () => {
      await server.stop(true);
      if (prisma !== undefined) {
        await prisma.$disconnect();
      }
    },
  };
}
