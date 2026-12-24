import { describe, expect, test } from "vitest";

import { FLAGS_SERVING_LIMITS, flagsPoolConfig } from "./postgres-pool.ts";

describe("flagsPoolConfig", () => {
  test("sets explicit pg.Pool sizing, timeouts, and keepalive", () => {
    expect(flagsPoolConfig("postgresql://flags@db/flags")).toEqual({
      connectionString: "postgresql://flags@db/flags",
      application_name: "flags",
      max: 25,
      connectionTimeoutMillis: 15_000,
      idleTimeoutMillis: 30_000,
      keepAlive: true,
      keepAliveInitialDelayMillis: 10_000,
    });
  });

  test("lets PostgreSQL cancel a slow statement before the client gives up on the connection", () => {
    expect(FLAGS_SERVING_LIMITS.query_timeout).toBeGreaterThan(
      FLAGS_SERVING_LIMITS.statement_timeout,
    );
  });
});
