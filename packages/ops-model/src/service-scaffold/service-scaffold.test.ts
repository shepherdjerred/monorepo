import { describe, expect, test } from "vitest";
import {
  defaultCollisionContext,
  detectScaffoldCollisions,
} from "./collisions.ts";
import { buildScaffoldPlan, safeBuildScaffoldPlan } from "./index.ts";
import {
  formatToolkitNewCommand,
  resolveServiceScaffoldSpec,
} from "./schema.ts";

describe("ServiceScaffoldSpecSchema", () => {
  test("resolves defaults for console (bun), web, worker, rust, and module", () => {
    const consoleSpec = resolveServiceScaffoldSpec({
      kind: "console",
      name: "inventory-audit",
      port: 7490,
      host: "inventory-audit",
    });
    expect(consoleSpec).toEqual({
      kind: "console",
      runtime: "bun",
      name: "inventory-audit",
      title: "Inventory audit",
      port: 7490,
      smokePort: 17_490,
      host: "inventory-audit",
      database: "postgres",
      flags: true,
      errors: true,
      otel: true,
      visibility: "private",
    });

    const moduleSpec = resolveServiceScaffoldSpec({
      kind: "module",
      name: "runbooks",
    });
    expect(moduleSpec).toEqual({
      kind: "module",
      runtime: "bun",
      name: "runbooks",
      title: "Runbooks",
      port: undefined,
      smokePort: undefined,
      host: undefined,
      database: "none",
      flags: false,
      errors: false,
      otel: false,
      visibility: "private",
    });

    const rustConsole = resolveServiceScaffoldSpec({
      kind: "console",
      runtime: "rust",
      name: "blob-store",
      port: 7491,
      host: "blob-store",
    });
    expect(rustConsole.database).toBe("none");
    expect(rustConsole.runtime).toBe("rust");
  });

  test("rejects invalid cross-field combinations", () => {
    expect(
      safeBuildScaffoldPlan({ kind: "module", runtime: "rust", name: "x" }).ok,
    ).toBe(false);
    expect(
      safeBuildScaffoldPlan({ kind: "module", name: "x", port: 7490 }).ok,
    ).toBe(false);
    expect(
      safeBuildScaffoldPlan({
        kind: "worker",
        name: "x",
        port: 7490,
        host: "x",
      }).ok,
    ).toBe(false);
    expect(
      safeBuildScaffoldPlan({ kind: "web", name: "x", port: 7490 }).ok,
    ).toBe(false);
    expect(
      safeBuildScaffoldPlan({
        kind: "console",
        runtime: "bun",
        name: "x",
        port: 7490,
        host: "x",
        database: "none",
      }).ok,
    ).toBe(false);
    expect(
      safeBuildScaffoldPlan({
        kind: "console",
        runtime: "rust",
        name: "x",
        port: 7490,
        host: "x",
        database: "postgres",
      }).ok,
    ).toBe(false);
    expect(
      safeBuildScaffoldPlan({
        kind: "web",
        name: "x",
        port: 55_536,
        host: "x",
      }).ok,
    ).toBe(false);
  });
});

describe("detectScaffoldCollisions", () => {
  test("detects existing service, host, port, and smoke-port collisions", () => {
    const context = defaultCollisionContext();
    const spec = resolveServiceScaffoldSpec({
      kind: "console",
      name: "tracker",
      port: 7351,
      host: "tracker",
    });
    const collisions = detectScaffoldCollisions(spec, context);
    const codes = collisions.map((c) => c.code);
    expect(codes).toContain("service_exists");
    expect(codes).toContain("host_exists");
    expect(codes).toContain("port_conflict");

    const smokeCollisionSpec = resolveServiceScaffoldSpec({
      kind: "web",
      name: "fresh-smoke-test",
      port: 17_351,
      host: "fresh-smoke-test",
    });
    const smokeCollisions = detectScaffoldCollisions(
      smokeCollisionSpec,
      context,
    );
    expect(smokeCollisions.map((c) => c.code)).toContain("smoke_port_conflict");
  });

  test("permits pre-provisioned private images listed in pendingPrivateImages", () => {
    const base = defaultCollisionContext();
    const context = {
      ...base,
      imageNames: [...base.imageNames, "preprov-svc"],
      pendingPrivateImages: ["preprov-svc"],
    };
    const plan = buildScaffoldPlan(
      {
        kind: "web",
        name: "preprov-svc",
        port: 7492,
        host: "preprov-svc",
        visibility: "private",
      },
      context,
    );
    expect(plan.collisions).toEqual([]);
    expect(
      plan.prerequisites.find((p) => p.id === "dockerhub-private-repo")?.status,
    ).toBe("satisfied");
  });

  test("detects existing Hub module collisions", () => {
    const plan = buildScaffoldPlan({
      kind: "module",
      name: "incidents",
    });
    expect(plan.collisions.map((c) => c.code)).toContain("module_exists");
  });
});

describe("buildScaffoldPlan", () => {
  test("plans zero infrastructure files for Hub modules", () => {
    const plan = buildScaffoldPlan({
      kind: "module",
      name: "runbooks",
      title: "Runbooks",
    });
    expect(plan.collisions).toEqual([]);
    expect(plan.activateCommand).toBeNull();
    expect(plan.command).toBe(
      "toolkit service new --kind module --name runbooks",
    );
    expect(plan.filesToCreate.some((f) => f.path.endsWith("Dockerfile"))).toBe(
      false,
    );
    expect(plan.filesToPatch.map((f) => f.path)).toEqual([
      "packages/alert-dashboard/architecture.config.ts",
      "packages/alert-dashboard/src/client/modules.ts",
      "packages/alert-dashboard/src/client/router.tsx",
      "packages/alert-dashboard/src/server/modules.ts",
    ]);
  });

  test("formats deterministic toolkit command with non-default flags", () => {
    const spec = resolveServiceScaffoldSpec({
      kind: "web",
      runtime: "rust",
      name: "edge-proxy",
      title: "Edge Proxy",
      port: 7495,
      host: "edge-proxy",
      flags: false,
      visibility: "public",
    });
    expect(formatToolkitNewCommand(spec)).toBe(
      "toolkit service new --kind web --name edge-proxy --runtime rust --port 7495 --host edge-proxy --title 'Edge Proxy' --no-flags --visibility public",
    );
  });

  test("plans full Bun console stack with Prisma, Flags, Errors, and Console registration", () => {
    const plan = buildScaffoldPlan({
      kind: "console",
      name: "fleet-notes",
      port: 7496,
      host: "fleet-notes",
    });
    expect(plan.collisions).toEqual([]);
    expect(plan.activateCommand).toBe("toolkit service activate fleet-notes");
    expect(plan.filesToPatch.map((f) => f.path)).toEqual(
      expect.arrayContaining([
        "scripts/checks/console-stack-rules.ts",
        "packages/errors/src/infrastructure/seed-projects.ts",
        "packages/feature-flags/src/deployments.ts",
        "packages/feature-flags/src/managed-flag-inventory.json",
        "scripts/generate/flag-usage-scopes.json",
        "turbo.json",
      ]),
    );
    expect(plan.filesToCreate.map((f) => f.path)).toEqual(
      expect.arrayContaining([
        "packages/fleet-notes/vitest.browser.config.ts",
        "packages/fleet-notes/src/client/conformance.test.ts",
        "packages/fleet-notes/src/client/conformance-allowlist.json",
        "packages/fleet-notes/prisma/migrations/0001_init/migration.sql",
      ]),
    );
  });
});
