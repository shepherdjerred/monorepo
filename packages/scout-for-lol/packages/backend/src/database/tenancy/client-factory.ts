import { PrismaClient } from "#generated/prisma/client/index.js";
import { PrismaPg } from "@prisma/adapter-pg";
import { createLogger } from "#src/logger.ts";
import { databaseQueriesTotal } from "#src/metrics/platform/database-metrics.ts";

const logger = createLogger("database");

/**
 * Construct a lazily-connected extended Prisma client.
 *
 * The pg pool opens no socket until a query is actually issued, so creating a
 * client does not require the database to be reachable during module import or
 * unit-test setup.
 */
export function createUnscopedPrismaClient(logLifecycle = false) {
  if (logLifecycle) {
    logger.info("🗄️  Initializing Prisma database client");
  }
  const basePrisma = new PrismaClient({
    adapter: new PrismaPg({
      connectionString:
        Bun.env["DATABASE_URL"] ??
        `postgres://scout@127.0.0.1:${Bun.env["SCOUT_PG_PORT"] ?? "5472"}/scout_dev_3000`,
      idleTimeoutMillis: 120_000,
      connectionTimeoutMillis: 10_000,
      query_timeout: 30_000,
      keepAlive: true,
      keepAliveInitialDelayMillis: 10_000,
    }),
  });
  const extended = basePrisma.$extends({
    query: {
      $allModels: {
        async $allOperations({ operation, args, query }) {
          databaseQueriesTotal.inc({ operation });
          return query(args);
        },
      },
    },
  });
  if (logLifecycle) {
    logger.info("✅ Database client initialized");
  }
  return extended;
}

export type UnscopedPrismaClient = ReturnType<
  typeof createUnscopedPrismaClient
>;

type UnscopedTxCallback = Extract<
  Parameters<UnscopedPrismaClient["$transaction"]>[0],
  (arg: never) => unknown
>;
export type UnscopedDb = Parameters<UnscopedTxCallback>[0];
