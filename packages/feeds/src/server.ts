import { randomBytes } from "node:crypto";
import path from "node:path";
import {
  initFeatureFlags,
  isEnabled,
  shutdownFeatureFlags,
} from "@shepherdjerred/feature-flags";
import type { ReportError } from "@shepherdjerred/console-server";
import {
  createFeedsConsoleServer,
  createFeedsReaderApp,
  type ReaderCredentialsConfig,
} from "./server/app.ts";
import { authFromEnv } from "./server/auth.ts";
import { deriveReaderCredentialFingerprint } from "./server/greader-ids.ts";
import { createFeedsMetrics, type FeedsMetrics } from "./server/metrics.ts";
import {
  createFeedsPoller,
  type CreateFeedsPollerDeps,
} from "./server/poller.ts";
import { PostgresFeedsStore } from "./server/postgres/store.ts";
import type { FeedsPoller, FeedsRepository } from "./server/types.ts";

const NON_NEGATIVE_INTEGER = /^(?:0|[1-9]\d*)$/u;

/**
 * Maximum Bun `idleTimeout` (255 s) on the console listener so synchronous
 * `POST /internal/refresh` (Temporal client timeout: 180 s) and manual
 * `/api/v1/refresh` sweeps across all feeds do not hit Bun's 10 s default
 * idle socket close (`ECONNRESET`).
 */
export const CONSOLE_SERVER_IDLE_TIMEOUT_SECONDS = 255;

/**
 * Bounded `idleTimeout` (60 s) on the public Reader API listener
 * (`feeds.sjer.red`): it does not mount `/internal/refresh` or
 * `/api/v1/refresh`, while `subscription/quickadd` and `subscription/edit`
 * can perform up to two sequential 15 s `safeFetch` hops during feed
 * autodiscovery (<= 30 s) and stay below Cloudflare's 100 s origin timeout.
 */
export const READER_SERVER_IDLE_TIMEOUT_SECONDS = 60;

function parseOptionalPort(
  raw: string | undefined,
  envName: string,
): number | undefined {
  if (raw === undefined || raw.length === 0) return undefined;
  if (!NON_NEGATIVE_INTEGER.test(raw)) {
    throw new Error(`Invalid ${envName}: ${raw}`);
  }
  const parsed = Number(raw);
  if (parsed < 0 || parsed > 65_535 || !Number.isSafeInteger(parsed)) {
    throw new Error(`Invalid ${envName}: ${raw}`);
  }
  return parsed;
}

function readerConfigFromEnv(
  env: NodeJS.ProcessEnv,
  requireReader: boolean,
): ReaderCredentialsConfig | undefined {
  const readerUser = env["FEEDS_READER_USER"]?.trim() ?? "sjerred";
  const readerPassword = env["FEEDS_READER_PASSWORD"];
  const writeTokenSecret = env["FEEDS_WRITE_TOKEN_SECRET"];
  if (readerPassword === undefined || readerPassword.length === 0) {
    if (requireReader) {
      throw new Error(
        "FEEDS_READER_PASSWORD is required when FEEDS_READER_PORT is set",
      );
    }
    return undefined;
  }
  return {
    readerUser,
    readerPassword,
    writeTokenSecret:
      writeTokenSecret !== undefined && writeTokenSecret.length > 0
        ? writeTokenSecret
        : randomBytes(32).toString("hex"),
  };
}

export type FeedsServer = {
  readonly port: number;
  readonly hostname: string | undefined;
  readonly readerPort: number | undefined;
  readonly stop: (closeActiveConnections?: boolean) => Promise<void>;
};

export type StartServerOptions = {
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly shouldRefresh?: (() => Promise<boolean>) | undefined;
  readonly fetchFeed?: CreateFeedsPollerDeps["fetchFeed"] | undefined;
  readonly nowSeconds?: (() => number) | undefined;
  readonly reportError?: ReportError | undefined;
  /** A store to serve instead of connecting to `DATABASE_URL` (tests). */
  readonly store?: FeedsRepository | undefined;
};

async function openStore(
  env: NodeJS.ProcessEnv,
  injected: FeedsRepository | undefined,
): Promise<FeedsRepository> {
  if (injected !== undefined) {
    return injected;
  }
  const databaseUrl = env["DATABASE_URL"] ?? "";
  if (databaseUrl === "") {
    throw new Error("DATABASE_URL is required");
  }
  return await PostgresFeedsStore.connect(databaseUrl);
}

async function evaluateRefreshFlag(): Promise<boolean> {
  const evaluated = await isEnabled("feeds-refresh-enabled", {
    default: true,
    targetingKey: "feeds",
  });
  return evaluated.value;
}

function resolveShouldRefresh(
  useFlags: boolean,
  custom: (() => Promise<boolean>) | undefined,
): (() => Promise<boolean>) | undefined {
  if (custom !== undefined) return custom;
  return useFlags ? evaluateRefreshFlag : undefined;
}

async function startOptionalReaderServer(options: {
  readonly readerPort: number | undefined;
  readonly reader: ReaderCredentialsConfig | undefined;
  readonly hostname: string;
  readonly store: FeedsRepository;
  readonly poller: FeedsPoller;
  readonly metrics: FeedsMetrics;
  readonly consoleServer: ReturnType<typeof Bun.serve>;
  readonly reportError?: ReportError | undefined;
}): Promise<ReturnType<typeof Bun.serve> | undefined> {
  const {
    readerPort,
    reader,
    hostname,
    store,
    poller,
    metrics,
    consoleServer,
    reportError,
  } = options;
  if (readerPort === undefined || reader === undefined) {
    return undefined;
  }
  const readerApp = createFeedsReaderApp({
    store,
    poller,
    reader,
    metrics,
    reportError,
  });
  let readerServer: ReturnType<typeof Bun.serve>;
  try {
    readerServer = Bun.serve({
      port: readerPort,
      hostname,
      idleTimeout: READER_SERVER_IDLE_TIMEOUT_SECONDS,
      fetch: readerApp.fetch,
    });
  } catch (error) {
    await consoleServer.stop(true);
    throw error;
  }
  if (readerServer.port === undefined) {
    await Promise.all([consoleServer.stop(true), readerServer.stop(true)]);
    throw new Error("feeds reader server did not bind a TCP port");
  }
  console.warn(`feeds reader listening on :${String(readerServer.port)}`);
  return readerServer;
}

async function shutdownOptionalFlags(useFlags: boolean): Promise<void> {
  if (useFlags) {
    await shutdownFeatureFlags();
  }
}

export async function startServer(
  port: number,
  hostname: string,
  options: StartServerOptions = {},
): Promise<FeedsServer> {
  const env = options.env ?? Bun.env;
  const readerPort = parseOptionalPort(
    env["FEEDS_READER_PORT"],
    "FEEDS_READER_PORT",
  );
  const auth = authFromEnv(env);
  const reader = readerConfigFromEnv(env, readerPort !== undefined);
  const flagsMode = env["FEATURE_FLAGS_MODE"]?.trim();
  const useFlags = flagsMode !== undefined && flagsMode !== "disabled";
  if (useFlags) {
    await initFeatureFlags({ environment: env });
  }
  const store = await openStore(env, options.store);
  try {
    const reconciled = await store.reconcileCatalog();
    if (reader !== undefined) {
      await store.syncReaderCredentialFingerprint(
        deriveReaderCredentialFingerprint(
          reader.readerUser,
          reader.readerPassword,
        ),
      );
    }
    console.warn(
      JSON.stringify({
        message: "feeds catalog reconciled",
        service: "feeds",
        upserted: reconciled.upserted,
        pruned: reconciled.pruned,
      }),
    );
    const metrics = createFeedsMetrics();
    const poller = createFeedsPoller({
      store,
      shouldRefresh: resolveShouldRefresh(useFlags, options.shouldRefresh),
      fetchFeed: options.fetchFeed,
    });
    const configuredClientRoot = env["FEEDS_CLIENT_ROOT"]?.trim();
    const clientRoot =
      configuredClientRoot !== undefined && configuredClientRoot.length > 0
        ? path.resolve(configuredClientRoot)
        : path.resolve(import.meta.dir, "../dist/client");
    const clientReady = await Bun.file(`${clientRoot}/index.html`).exists();
    const consoleServer = createFeedsConsoleServer({
      store,
      poller,
      auth,
      reader,
      port,
      hostname,
      idleTimeout: CONSOLE_SERVER_IDLE_TIMEOUT_SECONDS,
      metrics,
      nowSeconds: options.nowSeconds,
      reportError: options.reportError,
      ...(clientReady ? { clientRoot } : {}),
    });
    const server = consoleServer.start({ handleSignals: false });
    if (server.port === undefined) {
      await server.stop(true);
      await consoleServer.stop();
      throw new Error("feeds server did not bind a TCP port");
    }

    const readerServer = await startOptionalReaderServer({
      readerPort,
      reader,
      hostname,
      store,
      poller,
      metrics,
      consoleServer: server,
      reportError: options.reportError,
    });

    console.warn(`feeds listening on :${String(server.port)}`);
    return {
      port: server.port,
      hostname: server.hostname,
      readerPort: readerServer?.port,
      async stop(closeActiveConnections?: boolean) {
        await Promise.all([
          closeActiveConnections === true
            ? server.stop(true).then(() => consoleServer.stop())
            : consoleServer.stop(),
          readerServer?.stop(closeActiveConnections),
        ]);
        await store.close();
        await shutdownOptionalFlags(useFlags);
      },
    };
  } catch (error) {
    await store.close();
    await shutdownOptionalFlags(useFlags);
    throw error;
  }
}
