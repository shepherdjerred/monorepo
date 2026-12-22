import { describe, expect, test } from "vitest";

import { hubPoolConfig } from "./prisma-client.ts";

describe("hubPoolConfig", () => {
  test("sets explicit pg.Pool sizing, timeouts, and keepalive", () => {
    expect(hubPoolConfig("postgresql://hub@db/hub")).toEqual({
      connectionString: "postgresql://hub@db/hub",
      application_name: "alert-dashboard",
      max: 25,
      connectionTimeoutMillis: 15_000,
      idleTimeoutMillis: 30_000,
      keepAlive: true,
      keepAliveInitialDelayMillis: 10_000,
    });
  });

  test("rejects non-postgres URLs", () => {
    expect(() => hubPoolConfig("mysql://hub@db/hub")).toThrow(
      "DATABASE_URL must be a postgres:// or postgresql:// URL",
    );
  });
});
