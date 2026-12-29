import { CONSOLES } from "@shepherdjerred/ops-model/surfaces/console-telemetry-catalog.ts";
import { describe, expect, it } from "vitest";
import {
  BootstrapSchema,
  DATABASE_URL_REQUIRED_MESSAGE,
} from "#infrastructure/config.ts";
import { createInMemoryAnalyticsRepository } from "#infrastructure/memory/in-memory-repository.ts";
import { CONSOLE_TELEMETRY_PATH } from "#shared/console-telemetry.ts";
import { createAdminServer } from "./admin-app.ts";
import { adminFlags } from "./index.ts";

const packageRoot = import.meta.dir.replace(/\/src\/server$/u, "");

describe("analytics bootstrap", () => {
  it("requires DATABASE_URL", () => {
    for (const env of [
      {},
      { DATABASE_URL: "" },
      { DATABASE_URL: "   " },
    ] as const) {
      expect(() => BootstrapSchema.parse(env)).toThrow(
        DATABASE_URL_REQUIRED_MESSAGE,
      );
    }
  });

  it("accepts a configured database", () => {
    expect(
      BootstrapSchema.parse({ DATABASE_URL: "postgresql://u:p@127.0.0.1:1/db" })
        .DATABASE_URL,
    ).toBe("postgresql://u:p@127.0.0.1:1/db");
  });
});

describe("analytics readiness", () => {
  it("/readyz is 503 when the database ping fails, /healthz stays 200", async () => {
    const server = createAdminServer({
      consoleCaptureEnabled: () => Promise.resolve(true),
      repo: createInMemoryAnalyticsRepository({ healthy: () => false }),
      internalToken: undefined,
    });
    const health = await server.app.request("/healthz");
    const ready = await server.app.request("/readyz");
    expect(health.status).toBe(200);
    expect(ready.status).toBe(503);
  });
});

describe("analytics flags", () => {
  it("console capture follows its own flag", async () => {
    const asked: string[] = [];
    const server = createAdminServer({
      repo: createInMemoryAnalyticsRepository(),
      ...adminFlags({
        value: (name) => {
          asked.push(name);
          return Promise.resolve(name !== "consoleCaptureEnabled");
        },
      }),
    });
    // Invalid on purpose: only a switched-off endpoint answers it with 204.
    const response = await server.app.request(CONSOLE_TELEMETRY_PATH, {
      method: "POST",
      headers: { Origin: CONSOLES[0].origin },
      body: "not json",
    });
    expect(response.status).toBe(204);
    expect(asked).toEqual(["consoleCaptureEnabled"]);
  });
});

describe("analytics startup", () => {
  it("exits non-zero naming DATABASE_URL when it is blank", async () => {
    const child = Bun.spawn(["bun", "src/index.ts"], {
      cwd: packageRoot,
      env: {
        PATH: Bun.env["PATH"],
        HOME: Bun.env["HOME"],
        DATABASE_URL: "",
        PORT: "0",
        FEATURE_FLAGS_MODE: "disabled",
      },
      windowsHide: true,
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    const output = `${stdout}${stderr}`;

    expect(exitCode).not.toBe(0);
    expect(output).toContain("DATABASE_URL is required");
    expect(output).not.toContain("analytics_started");
  }, 30_000);
});
