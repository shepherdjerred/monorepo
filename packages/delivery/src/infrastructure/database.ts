import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";
import type { PoolClient, PoolConfig } from "pg";
import { PrismaClient } from "#generated/prisma/client.ts";

/** Prisma's budget for an ordinary interactive transaction. */
export const TRANSACTION_OPTIONS = { maxWait: 10_000, timeout: 15_000 };
/**
 * The longest transaction budget any operation takes: a catalog reconcile
 * (catalog/reconcile.ts). Raise this with it, or the server cancels its
 * statements first.
 */
export const CATALOG_TRANSACTION_TIMEOUT_MS = 120_000;
/** Probe a quiet socket this soon so a peer that vanished is noticed. */
export const KEEPALIVE_INITIAL_DELAY_MS = 10_000;

/**
 * Every wait on PostgreSQL is bounded (INC-147). A peer that vanishes without
 * a reset leaves a half-open socket, and an unbounded pool handed those out
 * until every query hung.
 *
 * - The server cancels a statement or an idle transaction that outlives the
 *   longest transaction budget, so a live connection answers with an error.
 * - `query_timeout` fires only when no answer arrives at all, after the server
 *   would have cancelled, so it marks a dead socket rather than a slow query.
 * - Acquisition waits no longer than Prisma's `maxWait`.
 */
export function poolConfig(connectionString: string): PoolConfig {
  return {
    connectionString,
    application_name: "delivery-api",
    options: "-c timezone=UTC",
    max: 25,
    connectionTimeoutMillis: TRANSACTION_OPTIONS.maxWait,
    idleTimeoutMillis: 10_000,
    keepAlive: true,
    keepAliveInitialDelayMillis: KEEPALIVE_INITIAL_DELAY_MS,
    statement_timeout: CATALOG_TRANSACTION_TIMEOUT_MS,
    idle_in_transaction_session_timeout: CATALOG_TRANSACTION_TIMEOUT_MS,
    query_timeout: CATALOG_TRANSACTION_TIMEOUT_MS + 5000,
  };
}

function warn(message: string, details: Record<string, unknown>) {
  console.warn(JSON.stringify({ message, ...details }));
}

/**
 * The adapter returns a transaction's client with a plain `release()` even
 * when COMMIT or ROLLBACK never got an answer, and pg-pool would keep it. A
 * client that is not idle still holds a transaction or a stuck query, so it is
 * closed instead and the pool drops it.
 */
function discardUnsettledClient(
  client: Pick<PoolClient, "getTransactionStatus" | "end">,
) {
  const status = client.getTransactionStatus();
  if (status === "I") return;
  warn("delivery_database_client_discarded", { transactionStatus: status });
  void client.end();
}

/** The API's pool; it never takes back a client that is not idle. */
export function createPool(connectionString: string) {
  const pool = new Pool(poolConfig(connectionString));
  pool.on("release", (_error, client) => {
    discardUnsettledClient(client);
  });
  return pool;
}

export function createDatabase(connectionString: string) {
  return new PrismaClient({
    adapter: new PrismaPg(createPool(connectionString), {
      disposeExternalPool: true,
      onPoolError: (error) => {
        warn("delivery_database_idle_client_error", { errorType: error.name });
      },
    }),
    transactionOptions: TRANSACTION_OPTIONS,
  });
}
export type Database = ReturnType<typeof createDatabase>;
