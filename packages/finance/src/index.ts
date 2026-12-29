import path from "node:path";
import { runWithServerErrors } from "@shepherdjerred/bugsink-config/server";
import { verifyConsoleSpaSmoke } from "@shepherdjerred/console-server";
import {
  assertMigrationsPresent,
  resolveMigrationsDir,
  runCliPrismaMigrations,
} from "@shepherdjerred/prisma-migrator";
import { loadBootstrap } from "./config.ts";
import { SimpleFinAdapter } from "./connectors/adapters/simplefin.ts";
import { ConnectorRegistry } from "./connectors/ports/registry.ts";
import {
  initializeObservability,
  shutdownObservability,
} from "./observability.ts";
import { startServer } from "./server.ts";
import { createPrismaFinanceStore } from "./server/prisma-store.ts";

const SMOKE_DATABASE_URL = "postgresql://smoke:smoke@127.0.0.1:15432/finance";

function resolveFinanceMigrationsDir(): string {
  return resolveMigrationsDir(
    "FINANCE_MIGRATIONS_DIR",
    path.resolve(import.meta.dir, "../prisma/migrations"),
  );
}

async function runFinanceSmoke(
  migrationsDir: string,
  clientRoot?: string,
): Promise<void> {
  const migrationCount = await assertMigrationsPresent(migrationsDir);
  const store = createPrismaFinanceStore(SMOKE_DATABASE_URL);
  const server = startServer(0, "127.0.0.1", {
    store,
    clientRoot: clientRoot ?? path.resolve(import.meta.dir, "../dist/client"),
  });
  try {
    await verifyConsoleSpaSmoke({
      origin: `http://127.0.0.1:${String(server.port)}`,
    });
  } finally {
    await server.stop();
    await store.disconnect();
  }
  process.stdout.write(
    `finance smoke passed (${String(migrationCount)} migrations)\n`,
  );
}

async function runFinanceMain(): Promise<void> {
  await runWithServerErrors(() => {
    const config = loadBootstrap();
    const clientRoot = Bun.env["FINANCE_CLIENT_ROOT"]?.trim();
    initializeObservability(config);
    const prismaStore =
      config.DATABASE_URL === undefined
        ? undefined
        : createPrismaFinanceStore(config.DATABASE_URL);
    const connectorRegistry = new ConnectorRegistry();
    const simpleFinAccessUrl = Bun.env["SIMPLEFIN_ACCESS_URL"]?.trim();
    if (simpleFinAccessUrl !== undefined && simpleFinAccessUrl.length > 0) {
      connectorRegistry.registerSyncProvider(
        new SimpleFinAdapter({ accessUrl: simpleFinAccessUrl }),
      );
    }
    const server = startServer(config.PORT, config.HOST, {
      ...(prismaStore === undefined ? {} : { store: prismaStore }),
      ...(clientRoot !== undefined && clientRoot.length > 0
        ? { clientRoot }
        : {}),
      connectorRegistry,
    });
    const shutdown = () => {
      void (async () => {
        try {
          await server.stop();
        } finally {
          await prismaStore?.disconnect();
          await shutdownObservability();
        }
      })();
    };
    process.once("SIGTERM", shutdown);
    process.once("SIGINT", shutdown);
    return Promise.resolve();
  });
}

if (process.argv.includes("--smoke")) {
  const clientRoot = Bun.env["FINANCE_CLIENT_ROOT"]?.trim();
  await runFinanceSmoke(
    resolveFinanceMigrationsDir(),
    clientRoot !== undefined && clientRoot.length > 0 ? clientRoot : undefined,
  );
} else if (process.argv.includes("--migrate")) {
  await runCliPrismaMigrations({
    serviceName: "finance",
    migrationsDir: resolveFinanceMigrationsDir(),
  });
} else {
  await runFinanceMain();
}
