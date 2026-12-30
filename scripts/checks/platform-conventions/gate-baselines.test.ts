import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { runBaselinesGate } from "./gate-baselines.ts";
import type { CapabilityMatrixEntry } from "./matrix.ts";
import type { AllowlistEntry } from "./rules.ts";

const tempRoots: string[] = [];

async function makeFixtureRepo(
  files: Readonly<Record<string, string>>,
): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "baselines-gate-"));
  tempRoots.push(root);
  for (const [relPath, content] of Object.entries(files)) {
    const fullPath = path.join(root, relPath);
    await mkdir(path.dirname(fullPath), { recursive: true });
    await writeFile(fullPath, content, "utf8");
  }
  return root;
}

function allow(id: string): AllowlistEntry {
  return {
    id,
    reason: "Fixture exception",
    owner: "test",
    removalCondition: "Remove once fixed",
  };
}

function runStrictBaselines(
  root: string,
  matrix: readonly CapabilityMatrixEntry[],
) {
  return runBaselinesGate(root, {
    matrix,
    nonTsBunServices: new Map(),
    healthProbesAllowlist: [],
    gracefulShutdownAllowlist: [],
    prismaMigratorAllowlist: [],
  });
}

afterEach(async () => {
  while (tempRoots.length > 0) {
    const root = tempRoots.pop();
    if (root !== undefined) {
      await rm(root, { recursive: true, force: true });
    }
  }
});

describe("runBaselinesGate (compliant & probes)", () => {
  test("passes for compliant direct HTTP, console-server, and runsIn worker services", async () => {
    const root = await makeFixtureRepo({
      "packages/api/package.json": JSON.stringify({
        name: "api",
        dependencies: { "@shepherdjerred/prisma-migrator": "workspace:*" },
      }),
      "packages/api/prisma/schema.prisma":
        'datasource db { provider = "postgresql" }\n',
      "packages/api/src/index.ts": [
        'import { runCliPrismaMigrations } from "@shepherdjerred/prisma-migrator";',
        'const routes = ["/healthz", "/readyz"];',
        'for (const sig of ["SIGTERM", "SIGINT"] as const) {',
        "  process.once(sig, () => void runCliPrismaMigrations);",
        "}",
        "export { routes };",
      ].join("\n"),
      "packages/console-app/package.json": JSON.stringify({
        name: "console-app",
      }),
      "packages/console-app/src/index.ts": [
        'import { createConsoleServer } from "@shepherdjerred/console-server";',
        'const server = createConsoleServer({ service: "console-app" });',
        "server.start();",
      ].join("\n"),
      "packages/console-empty-opts/package.json": JSON.stringify({
        name: "console-empty-opts",
      }),
      "packages/console-empty-opts/src/index.ts": [
        'import { createConsoleServer } from "@shepherdjerred/console-server";',
        'const server = createConsoleServer({ service: "console-empty-opts" });',
        "server.start({});",
      ].join("\n"),
      "packages/console-explicit-signals/package.json": JSON.stringify({
        name: "console-explicit-signals",
      }),
      "packages/console-explicit-signals/src/index.ts": [
        'import { createConsoleServer } from "@shepherdjerred/console-server";',
        'const server = createConsoleServer({ service: "console-explicit-signals" });',
        "server.start({ handleSignals: true });",
      ].join("\n"),
      "packages/worker/package.json": JSON.stringify({ name: "worker" }),
      "packages/worker/src/index.ts": "export const worker = true;\n",
      "packages/static-web/package.json": JSON.stringify({
        name: "static-web",
      }),
      "packages/static-web/src/index.ts": "export const page = true;\n",
    });

    const report = await runStrictBaselines(root, [
      { workspace: "packages/api", workloadClass: "hosted-web" },
      { workspace: "packages/console-app", workloadClass: "console" },
      { workspace: "packages/console-empty-opts", workloadClass: "console" },
      {
        workspace: "packages/console-explicit-signals",
        workloadClass: "console",
      },
      {
        workspace: "packages/worker",
        workloadClass: "hosted-worker",
        runsIn: "packages/api",
      },
      { workspace: "packages/static-web", workloadClass: "static-site" },
    ]);

    expect(report.ok).toBe(true);
    expect(report.violations).toEqual([]);
    expect(report.staleAllowlist).toEqual([]);
    expect(report.allowlistedCount).toBe(0);
  });

  test("fails when a new hosted HTTP service misses /healthz or /readyz (or hides them in comments/smoke.ts)", async () => {
    const root = await makeFixtureRepo({
      "packages/no-readyz/package.json": JSON.stringify({ name: "no-readyz" }),
      "packages/no-readyz/src/index.ts": [
        'const probe = "/healthz";',
        'process.on("SIGTERM", () => {});',
        'process.on("SIGINT", () => {});',
        "export { probe };",
      ].join("\n"),
      "packages/comment-only/package.json": JSON.stringify({
        name: "comment-only",
      }),
      "packages/comment-only/src/index.ts": [
        '// TODO: add "/healthz" and "/readyz"',
        'process.on("SIGTERM", () => {});',
        'process.on("SIGINT", () => {});',
      ].join("\n"),
      "packages/comment-only/src/smoke.ts": [
        'await fetch("http://127.0.0.1/healthz");',
        'await fetch("http://127.0.0.1/readyz");',
      ].join("\n"),
    });

    const report = await runStrictBaselines(root, [
      { workspace: "packages/no-readyz", workloadClass: "hosted-web" },
      { workspace: "packages/comment-only", workloadClass: "hosted-web" },
    ]);

    expect(report.ok).toBe(false);
    expect(report.violations).toEqual([
      "health-probes: unexpected violation packages/comment-only",
      "health-probes: unexpected violation packages/no-readyz",
    ]);
  });
});

describe("runBaselinesGate (shutdown, prisma & stale allowlists)", () => {
  test("fails when a hosted service lacks SIGTERM/SIGINT handlers (including kill-only or handleSignals: false)", async () => {
    const root = await makeFixtureRepo({
      "packages/kill-only/package.json": JSON.stringify({ name: "kill-only" }),
      "packages/kill-only/src/index.ts": [
        'const probes = ["/healthz", "/readyz"];',
        "declare const child: { kill(sig: string): void };",
        'child.kill("SIGTERM");',
        'child.kill("SIGINT");',
        "export { probes };",
      ].join("\n"),
      "packages/no-sigint/package.json": JSON.stringify({ name: "no-sigint" }),
      "packages/no-sigint/src/index.ts": [
        'process.on("SIGTERM", () => {});',
      ].join("\n"),
      "packages/signals-disabled/package.json": JSON.stringify({
        name: "signals-disabled",
      }),
      "packages/signals-disabled/src/index.ts": [
        'import { createConsoleServer } from "@shepherdjerred/console-server";',
        'const server = createConsoleServer({ service: "signals-disabled" });',
        "server.start({ handleSignals: false });",
      ].join("\n"),
    });

    const report = await runStrictBaselines(root, [
      { workspace: "packages/kill-only", workloadClass: "hosted-web" },
      { workspace: "packages/no-sigint", workloadClass: "hosted-worker" },
      { workspace: "packages/signals-disabled", workloadClass: "console" },
    ]);

    expect(report.ok).toBe(false);
    expect(report.violations).toEqual([
      "graceful-shutdown: unexpected violation packages/kill-only",
      "graceful-shutdown: unexpected violation packages/no-sigint",
      "graceful-shutdown: unexpected violation packages/signals-disabled",
    ]);
  });

  test("fails when a hosted Prisma service does not use @shepherdjerred/prisma-migrator", async () => {
    const root = await makeFixtureRepo({
      "packages/raw-prisma/package.json": JSON.stringify({
        name: "raw-prisma",
      }),
      "packages/raw-prisma/prisma/schema.prisma":
        'datasource db { provider = "postgresql" }\n',
      "packages/raw-prisma/src/index.ts": [
        'import { createConsoleServer } from "@shepherdjerred/console-server";',
        'createConsoleServer({ service: "raw-prisma" }).start();',
      ].join("\n"),
      "packages/unused-dep/package.json": JSON.stringify({
        name: "unused-dep",
        dependencies: { "@shepherdjerred/prisma-migrator": "workspace:*" },
      }),
      "packages/unused-dep/prisma/schema.prisma":
        'datasource db { provider = "postgresql" }\n',
      "packages/unused-dep/src/index.ts": [
        'import { createConsoleServer } from "@shepherdjerred/console-server";',
        'createConsoleServer({ service: "unused-dep" }).start();',
      ].join("\n"),
      "packages/smoke-only-migrator/package.json": JSON.stringify({
        name: "smoke-only-migrator",
        dependencies: { "@shepherdjerred/prisma-migrator": "workspace:*" },
      }),
      "packages/smoke-only-migrator/prisma/schema.prisma":
        'datasource db { provider = "postgresql" }\n',
      "packages/smoke-only-migrator/src/index.ts": [
        'import { createConsoleServer } from "@shepherdjerred/console-server";',
        'createConsoleServer({ service: "smoke-only-migrator" }).start();',
      ].join("\n"),
      "packages/smoke-only-migrator/src/smoke.ts": [
        'import { assertMigrationsPresent } from "@shepherdjerred/prisma-migrator";',
        "export { assertMigrationsPresent };",
      ].join("\n"),
      "packages/fixture-only-migrator/package.json": JSON.stringify({
        name: "fixture-only-migrator",
        dependencies: { "@shepherdjerred/prisma-migrator": "workspace:*" },
      }),
      "packages/fixture-only-migrator/prisma/schema.prisma":
        'datasource db { provider = "postgresql" }\n',
      "packages/fixture-only-migrator/src/index.ts": [
        'import { createConsoleServer } from "@shepherdjerred/console-server";',
        'createConsoleServer({ service: "fixture-only-migrator" }).start();',
      ].join("\n"),
      "packages/fixture-only-migrator/src/fixtures/seed.ts": [
        'import { runCliPrismaMigrations } from "@shepherdjerred/prisma-migrator";',
        "export { runCliPrismaMigrations };",
      ].join("\n"),
    });

    const report = await runStrictBaselines(root, [
      { workspace: "packages/raw-prisma", workloadClass: "hosted-web" },
      { workspace: "packages/unused-dep", workloadClass: "hosted-web" },
      {
        workspace: "packages/smoke-only-migrator",
        workloadClass: "hosted-web",
      },
      {
        workspace: "packages/fixture-only-migrator",
        workloadClass: "hosted-web",
      },
    ]);

    expect(report.ok).toBe(false);
    expect(report.violations).toEqual([
      "prisma-migrator: unexpected violation packages/fixture-only-migrator",
      "prisma-migrator: unexpected violation packages/raw-prisma",
      "prisma-migrator: unexpected violation packages/smoke-only-migrator",
      "prisma-migrator: unexpected violation packages/unused-dep",
    ]);
  });

  test("fails on stale allowlist entries and stale non-TS/Bun exclusions", async () => {
    const root = await makeFixtureRepo({
      "packages/good/package.json": JSON.stringify({
        name: "good",
        dependencies: { "@shepherdjerred/prisma-migrator": "workspace:*" },
      }),
      "packages/good/prisma/schema.prisma":
        'datasource db { provider = "postgresql" }\n',
      "packages/good/src/index.ts": [
        'import { createConsoleServer } from "@shepherdjerred/console-server";',
        'import { runCliPrismaMigrations } from "@shepherdjerred/prisma-migrator";',
        'createConsoleServer({ service: "good" }).start();',
        "export { runCliPrismaMigrations };",
      ].join("\n"),
    });

    const report = await runBaselinesGate(root, {
      matrix: [{ workspace: "packages/good", workloadClass: "hosted-web" }],
      nonTsBunServices: new Map([["packages/retired-rust", "Removed"]]),
      healthProbesAllowlist: [allow("packages/good")],
      gracefulShutdownAllowlist: [allow("packages/good")],
      prismaMigratorAllowlist: [allow("packages/good")],
    });

    expect(report.ok).toBe(false);
    expect(report.violations).toEqual([]);
    expect(report.staleAllowlist).toEqual([
      "non-ts-bun-hosted: stale exclusion entry packages/retired-rust",
      "health-probes: stale allowlist entry packages/good",
      "graceful-shutdown: stale allowlist entry packages/good",
      "prisma-migrator: stale allowlist entry packages/good",
    ]);
  });
});
