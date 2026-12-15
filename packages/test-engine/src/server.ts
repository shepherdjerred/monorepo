import { serveStatic } from "@hono/bun";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { Hono } from "hono";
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
}: AppOptions = {}): Hono {
  const app = new Hono();
  app.get("/healthz", (context) => context.text("ok"));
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

export function startServer(port: number, hostname: string) {
  const databaseUrl = Bun.env["DATABASE_URL"];
  const ingestToken = Bun.env["TEST_ENGINE_INGEST_TOKEN"];
  const repository: TestEngineRepository =
    databaseUrl !== undefined && databaseUrl.length > 0
      ? new PrismaTestEngineRepository(createPrismaClient(databaseUrl))
      : new InMemoryTestEngineRepository();

  const app = createApp({
    clientRoot: "./dist/client",
    repository,
    ingestToken,
  });
  const server = Bun.serve({
    port,
    hostname,
    idleTimeout: 120,
    fetch: app.fetch,
  });
  console.warn(`test-engine listening on :${String(server.port)}`);
  return server;
}
