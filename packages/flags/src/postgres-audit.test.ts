import { describe, expect, test } from "vitest";

import { flagsPoolConfig } from "./postgres-audit.ts";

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
});
