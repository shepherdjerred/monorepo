import path from "node:path";
import { createLogger } from "@shepherdjerred/otel-ts/logger";
import { runWithServerErrors } from "@shepherdjerred/errors-config/server";
import {
  initFeatureFlags,
  shutdownFeatureFlags,
} from "@shepherdjerred/feature-flags";
import {
  assertMigrationsPresent,
  resolveMigrationsDir,
  runCliPrismaMigrations,
} from "@shepherdjerred/prisma-migrator";
import {
  bootstrapAntispamConsumerToken,
  bootstrapFinanceConsumerToken,
} from "./auth/bootstrap.ts";
import { PrismaConsumerTokenStore } from "./auth/prisma-token-store.ts";
import {
  createBehaviorConfig,
  loadBootstrap,
  readMailboxEnv,
} from "./config.ts";
import {
  initializeObservability,
  shutdownObservability,
} from "./observability.ts";
import { startServer } from "./server.ts";
import { startMailboxLivePoller } from "./sync/live-poller.ts";
import {
  createMailboxPrismaClient,
  PrismaMailboxStore,
} from "./sync/prisma-store.ts";
import { createRawEmailObjectStoreFromEnv } from "./sync/s3-object-store.ts";
import { InProcessEventHub } from "./sync/store-types.ts";

const SMOKE_DATABASE_URL = "postgresql://smoke:smoke@127.0.0.1:15432/mailbox";

function resolveMailboxMigrationsDir(): string {
  return resolveMigrationsDir(
    "MAILBOX_MIGRATIONS_DIR",
    path.resolve(import.meta.dir, "../prisma/migrations"),
  );
}

async function runMailboxSmoke(migrationsDir: string): Promise<void> {
  const migrationCount = await assertMigrationsPresent(migrationsDir);
  const prisma = createMailboxPrismaClient(SMOKE_DATABASE_URL);
  const store = new PrismaMailboxStore(prisma);
  const tokenStore = new PrismaConsumerTokenStore(prisma);
  const httpServer = startServer(0, "127.0.0.1", { store, tokenStore });
  try {
    const health = await fetch(
      `http://127.0.0.1:${String(httpServer.port)}/healthz`,
      { signal: AbortSignal.timeout(5000) },
    );
    if (!health.ok) {
      throw new Error(
        `Smoke /healthz failed with status ${String(health.status)}`,
      );
    }
  } finally {
    await httpServer.stop();
    await store.disconnect();
  }
  process.stdout.write(
    `mailbox smoke passed (${String(migrationCount)} migrations)\n`,
  );
}

const logger = createLogger({ service: "mailbox" });

async function bootMailbox(): Promise<void> {
  const cfg = loadBootstrap();
  initializeObservability(cfg);
  await initFeatureFlags({
    onInitializationFailure: (message) => {
      logger.warn("mailbox_feature_flags_init_failed", { detail: message });
    },
  });
  const prisma =
    cfg.DATABASE_URL === undefined
      ? undefined
      : createMailboxPrismaClient(cfg.DATABASE_URL);
  if (prisma !== undefined) {
    await bootstrapFinanceConsumerToken(prisma);
    await bootstrapAntispamConsumerToken(prisma);
  }
  const dbStore =
    prisma === undefined ? undefined : new PrismaMailboxStore(prisma);
  const dbTokenStore =
    prisma === undefined ? undefined : new PrismaConsumerTokenStore(prisma);
  const eventHub = new InProcessEventHub();
  const objectStore = createRawEmailObjectStoreFromEnv({
    S3_ENDPOINT: cfg.S3_ENDPOINT,
    S3_BUCKET: cfg.S3_BUCKET,
    S3_ACCESS_KEY_ID: cfg.S3_ACCESS_KEY_ID,
    S3_SECRET_ACCESS_KEY: cfg.S3_SECRET_ACCESS_KEY,
    AWS_ACCESS_KEY_ID: cfg.AWS_ACCESS_KEY_ID,
    AWS_SECRET_ACCESS_KEY: cfg.AWS_SECRET_ACCESS_KEY,
    S3_REGION: cfg.S3_REGION,
    AWS_REGION: cfg.AWS_REGION,
  });
  const behavior = createBehaviorConfig(cfg.FEATURE_FLAGS_MODE === "flags");
  const livePoller =
    prisma === undefined || dbStore === undefined
      ? undefined
      : startMailboxLivePoller({
          prisma,
          store: dbStore,
          objectStore,
          eventHub,
          env: readMailboxEnv(),
          checkSyncEnabled: behavior.syncEnabled,
        });
  const httpServer = startServer(
    cfg.PORT,
    cfg.HOST,
    dbStore === undefined || dbTokenStore === undefined
      ? undefined
      : {
          store: dbStore,
          objectStore,
          tokenStore: dbTokenStore,
          eventHub,
          ...(livePoller?.executeMove === undefined
            ? {}
            : { executeMove: livePoller.executeMove }),
          ...(livePoller?.executeMarkAsSpam === undefined
            ? {}
            : { executeMarkAsSpam: livePoller.executeMarkAsSpam }),
        },
  );
  let shutdownPromise: Promise<void> | undefined;
  const stopAll = () => {
    if (shutdownPromise !== undefined) return;
    shutdownPromise = (async () => {
      livePoller?.stop();
      try {
        await httpServer.stop();
      } catch (error) {
        logger.error("mailbox_shutdown_failed", { error });
      } finally {
        await shutdownFeatureFlags();
        await dbStore?.disconnect();
        await shutdownObservability();
      }
    })();
  };
  for (const sig of ["SIGTERM", "SIGINT"] as const) {
    process.once(sig, stopAll);
  }
}

if (process.argv.includes("--smoke")) {
  await runMailboxSmoke(resolveMailboxMigrationsDir());
} else if (process.argv.includes("--migrate")) {
  await runCliPrismaMigrations({
    serviceName: "mailbox",
    migrationsDir: resolveMailboxMigrationsDir(),
  });
} else {
  await runWithServerErrors(bootMailbox);
}
