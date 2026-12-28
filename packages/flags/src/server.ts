import path from "node:path";
import { authFromEnv } from "./auth.ts";
import { createFlagsEvaluationApp, createFlagsServer } from "./app.ts";
import { drainFromEnv, type FlagsDrain } from "./drain.ts";
import { createFlagsMetrics } from "./metrics.ts";
import { PostgresFlagsStore } from "./postgres-store.ts";
import { asyncFlagsRepository, type FlagsRepository } from "./repository.ts";
import {
  createPostgresReadiness,
  type FlagsReadiness,
} from "./readiness/database.ts";
import { FlagStore } from "./store.ts";
import { createFlagsUsageTracker } from "./usage.ts";

const NON_NEGATIVE_INTEGER = /^(?:0|[1-9]\d*)$/u;

function resolveClientRoot(): string {
  const configured = Bun.env["FLAGS_CLIENT_ROOT"]?.trim();
  return configured !== undefined && configured.length > 0
    ? path.resolve(configured)
    : path.resolve(import.meta.dir, "../dist/client");
}

function parseEvaluationPort(raw: string | undefined): number | undefined {
  if (raw === undefined || raw.length === 0) return undefined;
  if (!NON_NEGATIVE_INTEGER.test(raw)) {
    throw new Error(`Invalid FLAGS_EVALUATION_PORT: ${raw}`);
  }
  const parsed = Number(raw);
  if (parsed < 0 || parsed > 65_535 || !Number.isSafeInteger(parsed)) {
    throw new Error(`Invalid FLAGS_EVALUATION_PORT: ${raw}`);
  }
  return parsed;
}

export type FlagsServer = {
  readonly port: number;
  readonly hostname: string | undefined;
  readonly evaluationPort: number | undefined;
  /** Drains both listeners, then closes the store. */
  readonly stop: () => Promise<void>;
  /**
   * What a signal runs: the drain (`drain.ts`) while proxies still route
   * here, then `stop`.
   */
  readonly shutdown: () => Promise<void>;
};

/**
 * Starts the management listener (the console server kit) and, when
 * `FLAGS_EVALUATION_PORT` is set, the credentialless evaluation listener.
 * `SIGTERM`/`SIGINT` run `shutdown` when `handleSignals` is on (the process).
 */
async function openConfiguredStore(): Promise<{
  readonly store: FlagsRepository;
  readonly database?: FlagsReadiness;
}> {
  const databaseUrl =
    Bun.env["FLAGS_DATABASE_URL"] ?? Bun.env["DATABASE_URL"] ?? "";
  if (databaseUrl.length > 0) {
    return {
      store: await PostgresFlagsStore.open(databaseUrl),
      database: createPostgresReadiness(databaseUrl),
    };
  }
  const databasePath = Bun.env["FLAGS_DATABASE_PATH"] ?? ":memory:";
  return { store: asyncFlagsRepository(FlagStore.open(databasePath)) };
}

export async function startServer(
  port: number,
  hostname: string,
  options: {
    readonly handleSignals?: boolean;
    /** @default drainFromEnv() */
    readonly drain?: FlagsDrain;
  } = {},
): Promise<FlagsServer> {
  const evaluationPort = parseEvaluationPort(Bun.env["FLAGS_EVALUATION_PORT"]);
  const auth = authFromEnv();
  const drain = options.drain ?? drainFromEnv();
  const { store, database } = await openConfiguredStore();
  const closeStore = async () => {
    await database?.close();
    await store.close();
  };
  // What `/readyz` reports on both listeners.
  const readiness = {
    ...(drain === undefined ? {} : { drain }),
    ...(database === undefined ? {} : { database }),
  };
  let evaluationServer: ReturnType<typeof Bun.serve> | undefined;
  // Once the management server exists, its `stop` closes the store.
  let stopManagement: (() => Promise<void>) | undefined;
  try {
    const seeded = await store.seedFromInventory({
      kind: "system",
      id: "seed",
    });
    console.warn(
      JSON.stringify({
        message: "flag inventory seed",
        service: "flags",
        seeded: seeded.seeded,
        unread: store.unreadDocuments(),
      }),
    );
    const metrics = createFlagsMetrics(store);
    const usage = createFlagsUsageTracker();
    const clientRoot = resolveClientRoot();
    const clientReady = await Bun.file(`${clientRoot}/index.html`).exists();
    const management = createFlagsServer({
      store,
      auth,
      metrics,
      usage,
      port,
      hostname,
      ...readiness,
      ...(clientReady ? { clientRoot } : {}),
      onShutdown: async () => {
        await evaluationServer?.stop();
        await closeStore();
      },
    });
    stopManagement = management.stop;
    const server = management.start({ handleSignals: false });
    if (server.port === undefined) {
      throw new Error("flags server did not bind a TCP port");
    }
    if (evaluationPort !== undefined) {
      const evaluationApp = createFlagsEvaluationApp({
        store,
        metrics,
        usage,
        ...readiness,
      });
      evaluationServer = Bun.serve({
        port: evaluationPort,
        hostname,
        fetch: evaluationApp.fetch,
      });
      if (evaluationServer.port === undefined) {
        throw new Error("flags evaluation server did not bind a TCP port");
      }
      console.warn(
        `flags evaluation listening on :${String(evaluationServer.port)}`,
      );
    }
    const shutdown = async () => {
      await drain?.untilDrained();
      await management.stop();
    };
    if (options.handleSignals ?? true) {
      const exitCleanly = async () => {
        await shutdown();
        // A trace export still connecting to an unreachable collector would
        // otherwise hold the stopped process open for tens of seconds.
        process.exit(0);
      };
      for (const signal of ["SIGTERM", "SIGINT"] as const) {
        process.once(signal, () => {
          void exitCleanly();
        });
      }
    }
    return {
      port: server.port,
      hostname: server.hostname,
      evaluationPort: evaluationServer?.port,
      stop: management.stop,
      shutdown,
    };
  } catch (error) {
    await (stopManagement === undefined ? closeStore() : stopManagement());
    throw error;
  }
}
