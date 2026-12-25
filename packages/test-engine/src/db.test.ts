import { expect, test } from "vitest";
import {
  createDatabaseAdapter,
  poolConfig,
  TRANSACTION_OPTIONS,
} from "./db.ts";

test("configures an explicit pg pool with bounded timeouts and keepalive", () => {
  const config = poolConfig("postgres://postgres@127.0.0.1:1/x");
  expect(config).toMatchObject({
    connectionString: "postgres://postgres@127.0.0.1:1/x",
    application_name: "test-engine",
    options: "-c timezone=UTC -c max_parallel_workers_per_gather=0",
    max: 25,
    connectionTimeoutMillis: 15_000,
    idleTimeoutMillis: 30_000,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
    statement_timeout: TRANSACTION_OPTIONS.timeout,
    idle_in_transaction_session_timeout: TRANSACTION_OPTIONS.timeout,
    query_timeout: TRANSACTION_OPTIONS.timeout + 5000,
  });
});

test("builds a PostgreSQL driver adapter without connecting", () => {
  const adapter = createDatabaseAdapter("postgres://postgres@127.0.0.1:1/x");
  expect(adapter.provider).toBe("postgres");
});
