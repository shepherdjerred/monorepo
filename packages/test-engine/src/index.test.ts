import { describe, expect, test } from "vitest";
import {
  DATABASE_URL_REQUIRED_MESSAGE,
  loadTestEngineBootstrap,
} from "./config.ts";
import { createApp } from "./server.ts";
import { InMemoryTestEngineRepository } from "./repository-memory.ts";

const packageRoot = import.meta.dir.replace(/\/src$/u, "");

describe("loadTestEngineBootstrap", () => {
  test("requires DATABASE_URL", () => {
    expect(() => loadTestEngineBootstrap({})).toThrow(
      DATABASE_URL_REQUIRED_MESSAGE,
    );
    expect(() => loadTestEngineBootstrap({ DATABASE_URL: "" })).toThrow(
      DATABASE_URL_REQUIRED_MESSAGE,
    );
    expect(() => loadTestEngineBootstrap({ DATABASE_URL: "  " })).toThrow(
      DATABASE_URL_REQUIRED_MESSAGE,
    );
  });

  test("accepts a configured database", () => {
    expect(
      loadTestEngineBootstrap({
        DATABASE_URL: "postgresql://u:p@127.0.0.1:1/db",
      }).DATABASE_URL,
    ).toBe("postgresql://u:p@127.0.0.1:1/db");
  });
});

describe("readiness", () => {
  test("/readyz is 503 when the database check fails", async () => {
    const app = createApp({
      repository: new InMemoryTestEngineRepository(),
      ready: () => Promise.reject(new Error("connection refused")),
    });
    const health = await app.request("/healthz");
    const ready = await app.request("/readyz");
    expect(health.status).toBe(200);
    expect(ready.status).toBe(503);
  });
});

describe("test-engine startup", () => {
  test("exits non-zero naming DATABASE_URL when it is missing", async () => {
    const inherited = Object.entries(Bun.env).filter(
      ([key, value]) => typeof value === "string" && key !== "DATABASE_URL",
    );
    const result = await Bun.$`bun src/index.ts`
      .cwd(packageRoot)
      .env({
        ...Object.fromEntries(inherited),
        BUGSINK_DSN: "",
        PORT: "0",
      })
      .quiet()
      .nothrow();
    const output = `${result.stdout.toString()}${result.stderr.toString()}`;

    expect(result.exitCode).not.toBe(0);
    expect(output).toContain("DATABASE_URL is required");
    expect(output).not.toContain("listening");
  }, 30_000);
});
