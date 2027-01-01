import path from "node:path";
import { runWithServerErrors } from "@shepherdjerred/errors-config/server";
import { verifyConsoleSpaSmoke } from "@shepherdjerred/console-server";
import { createLogger } from "@shepherdjerred/otel-ts/logger";
import {
  assertMigrationsPresent,
  resolveMigrationsDir,
  runCliPrismaMigrations,
} from "@shepherdjerred/prisma-migrator";
import {
  type Bootstrap,
  createBehaviorConfig,
  loadBootstrap,
  loadGatewayCredentials,
  resolveClientRoot,
} from "./config.ts";
import { SimpleFinAdapter } from "./connectors/adapters/simplefin.ts";
import { SnapTradeAdapter } from "./connectors/adapters/snaptrade.ts";
import { ConnectorRegistry } from "./connectors/ports/registry.ts";
import {
  initializeObservability,
  shutdownObservability,
} from "./observability.ts";
import { createLlmCategorizerRun } from "./enrichment/llm/categorizer.ts";
import { type CreateHandlerOptions, startServer } from "./server.ts";
import type { SourceId } from "./server/ledger/source-health.ts";
import { createPrismaFinanceStore } from "./server/prisma-store.ts";

const SMOKE_DATABASE_URL = "postgresql://smoke:smoke@127.0.0.1:15432/finance";
const logger = createLogger({ service: "finance" });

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
  const store = createPrismaFinanceStore(SMOKE_DATABASE_URL, []);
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

function configureSources(config: Bootstrap): {
  readonly connectorRegistry: ConnectorRegistry;
  readonly sources: readonly SourceId[];
} {
  const connectorRegistry = new ConnectorRegistry();
  const sources: SourceId[] = [];
  if (config.SIMPLEFIN_ACCESS_URL !== undefined) {
    connectorRegistry.registerSyncProvider(
      new SimpleFinAdapter({ accessUrl: config.SIMPLEFIN_ACCESS_URL }),
    );
    sources.push("simplefin");
  }
  const { SNAPTRADE_CLIENT_ID, SNAPTRADE_CONSUMER_KEY } = config;
  if (
    SNAPTRADE_CLIENT_ID !== undefined &&
    SNAPTRADE_CONSUMER_KEY !== undefined
  ) {
    connectorRegistry.registerSyncProvider(
      new SnapTradeAdapter({
        clientId: SNAPTRADE_CLIENT_ID,
        consumerKey: SNAPTRADE_CONSUMER_KEY,
      }),
    );
    sources.push("snaptrade");
  }
  if (config.WALLETFEED_HMAC_SECRET !== undefined) sources.push("walletfeed");
  return { connectorRegistry, sources };
}

/** Without the gateway's settings grooming runs on rules and history alone. */
function configureModel(): Pick<CreateHandlerOptions, "startModelRun"> {
  const credentials = loadGatewayCredentials();
  if (credentials.gateway === undefined) return {};
  const behavior = createBehaviorConfig();
  return {
    startModelRun: async (metricsRegister, spent) =>
      createLlmCategorizerRun({
        credentials,
        limits: await behavior.value("llmCategorizerLimits"),
        spent,
        metricsRegister,
      }),
  };
}

async function runFinanceMain(): Promise<void> {
  await runWithServerErrors(() => {
    const config = loadBootstrap();
    const clientRoot = config.FINANCE_CLIENT_ROOT?.trim();
    initializeObservability(config);
    const { connectorRegistry, sources } = configureSources(config);
    const store = createPrismaFinanceStore(config.DATABASE_URL, sources);
    const server = startServer(config.PORT, config.HOST, {
      store,
      ...(clientRoot !== undefined && clientRoot.length > 0
        ? { clientRoot }
        : {}),
      ...(config.WALLETFEED_HMAC_SECRET === undefined
        ? {}
        : { walletFeedSecret: config.WALLETFEED_HMAC_SECRET }),
      ...(config.FINANCE_INTERNAL_TOKEN === undefined
        ? {}
        : { internalToken: config.FINANCE_INTERNAL_TOKEN }),
      connectorRegistry,
      ...configureModel(),
    });
    let shutdownPromise: Promise<void> | undefined;
    const shutdown = () => {
      if (shutdownPromise !== undefined) return;
      shutdownPromise = (async () => {
        try {
          await server.stop();
        } catch (error) {
          logger.error("finance_shutdown_failed", { error });
        } finally {
          await store.disconnect();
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
  await runFinanceSmoke(resolveFinanceMigrationsDir(), resolveClientRoot());
} else if (process.argv.includes("--migrate")) {
  await runCliPrismaMigrations({
    serviceName: "finance",
    migrationsDir: resolveFinanceMigrationsDir(),
  });
} else {
  await runFinanceMain();
}
