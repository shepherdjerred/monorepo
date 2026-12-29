import path from "node:path";
import { runWithServerErrors } from "@shepherdjerred/bugsink-config/server";
import { verifyConsoleSpaSmoke } from "@shepherdjerred/console-server";
import {
  initFeatureFlags,
  shutdownFeatureFlags,
} from "@shepherdjerred/feature-flags";
import { createLlmRuntime } from "@shepherdjerred/llm-runtime";
import {
  assertMigrationsPresent,
  resolveMigrationsDir,
  runCliPrismaMigrations,
} from "@shepherdjerred/prisma-migrator";
import { createBehaviorConfig, loadBootstrap } from "./config.ts";
import { createPrismaClient } from "./db.ts";
import { createRuntimeModelClassifier } from "./engine/stage2-classifier.ts";
import { createMailboxClient } from "./mailbox/client.ts";
import {
  initializeObservability,
  shutdownObservability,
} from "./observability.ts";
import { createApp, startServer } from "./server.ts";
import { InMemoryAntispamRepository } from "./store/memory-repository.ts";
import { PrismaAntispamRepository } from "./store/prisma-repository.ts";

const SMOKE_DATABASE_URL = "postgresql://smoke:smoke@127.0.0.1:15432/antispam";

function resolveAntispamMigrationsDir(): string {
  return resolveMigrationsDir(
    "ANTISPAM_MIGRATIONS_DIR",
    path.resolve(import.meta.dir, "../prisma/migrations"),
  );
}

async function runAntispamSmoke(
  migrationsDir: string,
  clientRoot?: string,
): Promise<void> {
  const migrationCount = await assertMigrationsPresent(migrationsDir);
  const prisma = createPrismaClient(SMOKE_DATABASE_URL);
  const repository = new PrismaAntispamRepository(prisma);
  const server = createApp({
    repository,
    clientRoot: clientRoot ?? path.resolve(import.meta.dir, "../dist/client"),
    hostname: "127.0.0.1",
    port: 0,
  });

  const listener = server.start({ handleSignals: false });
  try {
    await verifyConsoleSpaSmoke({
      origin: `http://127.0.0.1:${String(listener.port)}`,
    });
  } finally {
    await server.stop();
    await prisma.$disconnect();
  }

  process.stdout.write(
    `antispam smoke passed (${String(migrationCount)} migrations)\n`,
  );
}

async function runAntispamMain(): Promise<void> {
  await runWithServerErrors(async () => {
    const config = loadBootstrap();
    const clientRoot = Bun.env["ANTISPAM_CLIENT_ROOT"]?.trim();
    initializeObservability(config);

    const useFlags =
      config.FEATURE_FLAGS_MODE !== undefined &&
      config.FEATURE_FLAGS_MODE !== "disabled";

    if (useFlags) {
      await initFeatureFlags({
        environment: Bun.env,
        onInitializationFailure: (message) => {
          console.warn(
            JSON.stringify({
              message: "antispam_flags_init_failed",
              service: "antispam",
              error: message,
            }),
          );
        },
      });
    }

    const behavior = createBehaviorConfig(useFlags);
    const prisma =
      config.DATABASE_URL === undefined
        ? undefined
        : createPrismaClient(config.DATABASE_URL);
    const repository =
      prisma === undefined
        ? new InMemoryAntispamRepository()
        : new PrismaAntispamRepository(prisma);

    const mailbox = createMailboxClient({
      baseUrl: config.MAILBOX_URL,
      ...(config.MAILBOX_TOKEN === undefined
        ? {}
        : { token: config.MAILBOX_TOKEN }),
    });

    const classifyWithModel =
      config.LLM_GATEWAY_API_KEY === undefined
        ? undefined
        : createRuntimeModelClassifier(
            createLlmRuntime({
              service: "antispam",
              appName: "antispam",
              credentials: {
                gateway: {
                  url: config.LLM_GATEWAY_URL,
                  apiKey: config.LLM_GATEWAY_API_KEY,
                  caller: "antispam",
                },
              },
            }),
          );

    startServer(config.PORT, config.HOST, {
      ...(clientRoot !== undefined && clientRoot.length > 0
        ? { clientRoot }
        : {}),
      repository,
      mailbox,
      getFlags: behavior.pipelineFlags,
      ...(classifyWithModel === undefined ? {} : { classifyWithModel }),
      ...(prisma === undefined
        ? {}
        : {
            ready: {
              database: async () => {
                await prisma.$queryRaw`SELECT 1`;
                return true;
              },
            },
          }),
      onShutdown: async () => {
        await Promise.all([
          prisma?.$disconnect(),
          useFlags ? shutdownFeatureFlags() : Promise.resolve(),
          shutdownObservability(),
        ]);
      },
    });
  });
}

if (process.argv.includes("--smoke")) {
  const clientRoot = Bun.env["ANTISPAM_CLIENT_ROOT"]?.trim();
  await runAntispamSmoke(
    resolveAntispamMigrationsDir(),
    clientRoot !== undefined && clientRoot.length > 0 ? clientRoot : undefined,
  );
} else if (process.argv.includes("--migrate")) {
  await runCliPrismaMigrations({
    serviceName: "antispam",
    migrationsDir: resolveAntispamMigrationsDir(),
  });
} else {
  await runAntispamMain();
}
