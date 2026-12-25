import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "#generated/prisma/client.ts";

/** Interactive transaction budget for run ingestion and writes. */
export const TRANSACTION_OPTIONS = {
  maxWait: 15_000,
  timeout: 60_000,
} as const;

/** Probe a quiet socket this soon so a peer that vanished is noticed. */
const KEEPALIVE_INITIAL_DELAY_MS = 10_000;

/**
 * Explicit pg.Pool configuration passed to PrismaPg so connections are
 * bounded, dead sockets are detected promptly, and concurrent CI ingests
 * plus dashboard queries do not exhaust the default 10-connection pool.
 */
export function poolConfig(connectionString: string) {
  return {
    connectionString,
    application_name: "test-engine",
    // The database has one CPU: a parallel page query would only take CPU time
    // from uploads.
    options: "-c timezone=UTC -c max_parallel_workers_per_gather=0",
    max: 25,
    connectionTimeoutMillis: TRANSACTION_OPTIONS.maxWait,
    idleTimeoutMillis: 30_000,
    keepAlive: true,
    keepAliveInitialDelayMillis: KEEPALIVE_INITIAL_DELAY_MS,
    statement_timeout: TRANSACTION_OPTIONS.timeout,
    idle_in_transaction_session_timeout: TRANSACTION_OPTIONS.timeout,
    query_timeout: TRANSACTION_OPTIONS.timeout + 5000,
  };
}

/** The driver adapter the generated Prisma client takes for PostgreSQL. */
export function createDatabaseAdapter(connectionString: string): PrismaPg {
  return new PrismaPg(poolConfig(connectionString), {
    onPoolError: (error) => {
      console.warn(
        JSON.stringify({
          message: "test_engine_database_idle_client_error",
          errorType: error.name,
        }),
      );
    },
  });
}

export function createPrismaClient(connectionString: string): PrismaClient {
  return new PrismaClient({
    adapter: createDatabaseAdapter(connectionString),
    transactionOptions: TRANSACTION_OPTIONS,
  });
}
