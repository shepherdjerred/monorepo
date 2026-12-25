import { PrismaPg } from "@prisma/adapter-pg";
import { Pool, type PoolConfig } from "pg";
import { PrismaClient } from "#generated/prisma/client.ts";

export function flagsPoolConfig(databaseUrl: string) {
  return {
    connectionString: databaseUrl,
    application_name: "flags",
    max: 25,
    connectionTimeoutMillis: 15_000,
    idleTimeoutMillis: 30_000,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
  };
}

/**
 * Limits for the server's pool, whose statements are all short: Prisma ends an
 * interactive transaction after 5 s, and reads take milliseconds. PostgreSQL
 * cancels a slow statement or an idle transaction first, so `query_timeout`
 * expires only when no answer arrives at all: the connection is dead. Without
 * it, evaluations wait on dead connections until TCP gives up. The SQLite
 * importer has its own pool without these limits, because its copy may run
 * for minutes.
 */
export const FLAGS_SERVING_LIMITS = {
  statement_timeout: 5000,
  idle_in_transaction_session_timeout: 5000,
  query_timeout: 6000,
} as const satisfies PoolConfig;

/**
 * A pool that never takes back a connection with an open transaction or an
 * unanswered query. The Prisma adapter releases a transaction's connection as
 * healthy even when its ROLLBACK timed out, and the next query would then run
 * inside that transaction.
 */
export function createFlagsPool(
  databaseUrl: string,
  overrides: PoolConfig = {},
): Pool {
  const pool = new Pool({ ...flagsPoolConfig(databaseUrl), ...overrides });
  pool.on("release", (_error, client) => {
    if (client.getTransactionStatus() !== "I") void client.end();
  });
  return pool;
}

export function createFlagsPrismaClient(
  databaseUrl: string,
  overrides: PoolConfig = {},
): PrismaClient {
  return createPrismaClientOn(createFlagsPool(databaseUrl, overrides));
}

/** The client owns `pool`: disconnecting it ends the pool. */
export function createPrismaClientOn(pool: Pool): PrismaClient {
  return new PrismaClient({
    adapter: new PrismaPg(pool, {
      disposeExternalPool: true,
      onPoolError: (error) => {
        console.warn(
          JSON.stringify({
            message: "flags_database_idle_client_error",
            errorType: error.name,
          }),
        );
      },
    }),
  });
}
