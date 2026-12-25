import { describe, expect, test } from "vitest";
import {
  DATABASE_URL_REQUIRED_MESSAGE,
  INGEST_TOKEN_REQUIRED_MESSAGE,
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

  test("requires TEST_ENGINE_INGEST_TOKEN", () => {
    const env = { DATABASE_URL: "postgresql://u:p@127.0.0.1:1/db" };
    for (const token of [undefined, "", "  "]) {
      expect(() =>
        loadTestEngineBootstrap({ ...env, TEST_ENGINE_INGEST_TOKEN: token }),
      ).toThrow(INGEST_TOKEN_REQUIRED_MESSAGE);
    }
  });

  test("accepts a configured database and ingest token", () => {
    expect(
      loadTestEngineBootstrap({
        DATABASE_URL: "postgresql://u:p@127.0.0.1:1/db",
        TEST_ENGINE_INGEST_TOKEN: "token",
      }),
    ).toMatchObject({
      DATABASE_URL: "postgresql://u:p@127.0.0.1:1/db",
      TEST_ENGINE_INGEST_TOKEN: "token",
    });
  });
});

describe("readiness", () => {
  test("/readyz is 503 when the database check fails", async () => {
    const app = createApp({
      repository: new InMemoryTestEngineRepository(),
      ready: () => Promise.reject(new Error("connection refused")),
      ingestToken: undefined,
    });
    const health = await app.request("/healthz");
    const ready = await app.request("/readyz");
    expect(health.status).toBe(200);
    expect(ready.status).toBe(503);
  });
});

describe("test-engine startup", () => {
  test.each([
    {
      missing: "DATABASE_URL",
      env: { TEST_ENGINE_INGEST_TOKEN: "token" },
    },
    {
      missing: "TEST_ENGINE_INGEST_TOKEN",
      env: { DATABASE_URL: "postgresql://u:p@127.0.0.1:1/db" },
    },
  ])(
    "exits non-zero naming $missing when it is missing",
    async (scenario) => {
      const inherited = Object.entries(Bun.env).filter(
        ([key, value]) =>
          typeof value === "string" &&
          key !== "DATABASE_URL" &&
          key !== "TEST_ENGINE_INGEST_TOKEN",
      );
      const result = await Bun.$`bun src/index.ts`
        .cwd(packageRoot)
        .env({
          ...Object.fromEntries(inherited),
          ...scenario.env,
          ERRORS_DSN: "",
          BUGSINK_DSN: "",
          PORT: "0",
        })
        .quiet()
        .nothrow();
      const output = `${result.stdout.toString()}${result.stderr.toString()}`;

      expect(result.exitCode).not.toBe(0);
      expect(output).toContain(`${scenario.missing} is required`);
      expect(output).not.toContain("listening");
    },
    30_000,
  );
});
