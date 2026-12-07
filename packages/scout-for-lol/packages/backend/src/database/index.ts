import { PrismaClient } from "#generated/prisma/client/index.js";
import { PrismaPg } from "@prisma/adapter-pg";
import { z } from "zod";
import { createLogger } from "#src/logger.ts";
import { databaseQueriesTotal } from "#src/metrics/platform/database-metrics.ts";

const logger = createLogger("database");

const TransientDatabaseErrorCodeSchema = z.object({
  code: z.enum([
    "EAI_AGAIN",
    "ENOTFOUND",
    "ECONNREFUSED",
    "ECONNRESET",
    "ETIMEDOUT",
    "P1001",
    "P1002",
    "P2024",
  ]),
});

const ErrorWithCauseSchema = z.object({
  cause: z.unknown(),
});

/**
 * Identifies transient PostgreSQL / DNS connectivity failures that Temporal
 * activity retries should absorb without paging error tracking on the first
 * attempt.
 */
export function isTransientDatabaseError(error: unknown, depth = 0): boolean {
  if (error === null || error === undefined || depth > 3) {
    return false;
  }
  if (TransientDatabaseErrorCodeSchema.safeParse(error).success) {
    return true;
  }
  const withCause = ErrorWithCauseSchema.safeParse(error);
  return (
    withCause.success &&
    withCause.data.cause !== undefined &&
    isTransientDatabaseError(withCause.data.cause, depth + 1)
  );
}

logger.info("🗄️  Initializing Prisma database client");

const basePrisma = new PrismaClient({
  // The pg pool connects lazily on first query, so importing this module does
  // not require the database to be reachable — test-setup.ts relies on that to
  // stub DATABASE_URL before mocks intercept the singleton.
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

export const prisma = basePrisma.$extends({
  query: {
    $allModels: {
      async $allOperations({ operation, args, query }) {
        databaseQueriesTotal.inc({ operation });
        return query(args);
      },
    },
  },
});

export type ExtendedPrismaClient = typeof prisma;

/**
 * The transaction client that the extended Prisma client supplies to
 * `$transaction` callbacks.
 *
 * This belongs with the client rather than an application helper so repository
 * modules can accept an atomic client without depending on a feature layer.
 */
type TxCallback = Extract<
  Parameters<ExtendedPrismaClient["$transaction"]>[0],
  (arg: never) => unknown
>;
export type Db = Parameters<TxCallback>[0];

logger.info("✅ Database client initialized");
