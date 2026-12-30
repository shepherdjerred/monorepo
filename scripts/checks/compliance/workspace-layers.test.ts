import { describe, expect, test } from "vitest";
import path from "node:path";
import { z } from "zod";
import {
  collectWorkspaceLayerErrors,
  WORKSPACE_LAYER_ALLOWLIST,
  WORKSPACE_TIERS,
  type WorkspacePackageManifest,
  type WorkspaceTier,
} from "./workspace-layers.ts";

function makePackages(
  entries: Record<string, WorkspacePackageManifest>,
): ReadonlyMap<string, WorkspacePackageManifest> {
  return new Map(Object.entries(entries));
}

const siblingServiceTiers: Record<string, WorkspaceTier> = {
  "packages/svc-a": "service-or-console",
  "packages/svc-b": "service-or-console",
};

const siblingServiceDepPackages = makePackages({
  "packages/svc-a": {
    name: "@repo/svc-a",
    dependencies: { "@repo/svc-b": "workspace:*" },
  },
  "packages/svc-b": { name: "@repo/svc-b" },
});

describe("collectWorkspaceLayerErrors", () => {
  test("accepts valid downward and same-tier library dependencies", () => {
    const tiers: Record<string, WorkspaceTier> = {
      "packages/core": "foundation-lib",
      "packages/domain": "domain-lib",
      "packages/service": "service-or-console",
      "packages/cli": "orchestrator-or-cli",
    };
    const packages = makePackages({
      "packages/core": { name: "@repo/core" },
      "packages/domain": {
        name: "@repo/domain",
        dependencies: { "@repo/core": "workspace:*" },
      },
      "packages/service": {
        name: "@repo/service",
        dependencies: {
          "@repo/core": "workspace:*",
          "@repo/domain": "workspace:*",
        },
      },
      "packages/cli": {
        name: "@repo/cli",
        dependencies: { "@repo/service": "workspace:*" },
      },
    });
    expect(
      collectWorkspaceLayerErrors(packages, { tiers, allowlist: {} }),
    ).toEqual([]);
  });

  test("rejects a foundation-lib depending on a service-or-console", () => {
    const tiers: Record<string, WorkspaceTier> = {
      "packages/core": "foundation-lib",
      "packages/service": "service-or-console",
    };
    const packages = makePackages({
      "packages/core": {
        name: "@repo/core",
        dependencies: { "@repo/service": "workspace:*" },
      },
      "packages/service": { name: "@repo/service" },
    });
    expect(
      collectWorkspaceLayerErrors(packages, { tiers, allowlist: {} }),
    ).toEqual([
      'packages/core (foundation-lib, tier 0) cannot depend on packages/service (service-or-console, tier 2) via dependencies "@repo/service"',
    ]);
  });

  test("rejects a service-or-console depending on an orchestrator-or-cli", () => {
    const tiers: Record<string, WorkspaceTier> = {
      "packages/service": "service-or-console",
      "packages/cli": "orchestrator-or-cli",
    };
    const packages = makePackages({
      "packages/service": {
        name: "@repo/service",
        peerDependencies: { "@repo/cli": "workspace:*" },
      },
      "packages/cli": { name: "@repo/cli" },
    });
    expect(
      collectWorkspaceLayerErrors(packages, { tiers, allowlist: {} }),
    ).toEqual([
      'packages/service (service-or-console, tier 2) cannot depend on packages/cli (orchestrator-or-cli, tier 3) via peerDependencies "@repo/cli"',
    ]);
  });

  test("rejects unallowlisted sibling service-to-service dependencies", () => {
    expect(
      collectWorkspaceLayerErrors(siblingServiceDepPackages, {
        tiers: siblingServiceTiers,
        allowlist: {},
      }),
    ).toEqual([
      'packages/svc-a (service-or-console) cannot depend on sibling service packages/svc-b (service-or-console) via dependencies "@repo/svc-b"',
    ]);
  });

  test("rejects circular workspace dependency cycles", () => {
    const tiers: Record<string, WorkspaceTier> = {
      "packages/lib-a": "domain-lib",
      "packages/lib-b": "domain-lib",
      "packages/lib-c": "domain-lib",
    };
    const packages = makePackages({
      "packages/lib-a": {
        name: "@repo/lib-a",
        dependencies: { "@repo/lib-b": "workspace:*" },
      },
      "packages/lib-b": {
        name: "@repo/lib-b",
        dependencies: { "@repo/lib-c": "workspace:*" },
      },
      "packages/lib-c": {
        name: "@repo/lib-c",
        dependencies: { "@repo/lib-a": "workspace:*" },
      },
    });
    expect(
      collectWorkspaceLayerErrors(packages, { tiers, allowlist: {} }),
    ).toEqual([
      "circular workspace dependency cycle: packages/lib-a -> packages/lib-b -> packages/lib-c -> packages/lib-a",
    ]);
  });

  test("rejects stale allowlist entries when the violation is removed", () => {
    const tiers: Record<string, WorkspaceTier> = {
      "packages/svc-a": "service-or-console",
      "packages/svc-b": "service-or-console",
    };
    const packages = makePackages({
      "packages/svc-a": { name: "@repo/svc-a" },
      "packages/svc-b": { name: "@repo/svc-b" },
    });
    expect(
      collectWorkspaceLayerErrors(packages, {
        tiers,
        allowlist: {
          "packages/svc-a -> packages/svc-b": "legacy cross-service link",
        },
      }),
    ).toEqual([
      'stale workspace layer allowlist entry "packages/svc-a -> packages/svc-b": edge is no longer a layer violation; remove it from WORKSPACE_LAYER_ALLOWLIST',
    ]);
  });

  test("permits an explicitly allowlisted cross-service edge while it remains", () => {
    expect(
      collectWorkspaceLayerErrors(siblingServiceDepPackages, {
        tiers: siblingServiceTiers,
        allowlist: {
          "packages/svc-a -> packages/svc-b": "tracked extraction",
        },
      }),
    ).toEqual([]);
  });

  test("reports missing and stale tier assignments", () => {
    const tiers: Record<string, WorkspaceTier> = {
      "packages/removed": "foundation-lib",
    };
    const packages = makePackages({
      "packages/unassigned": { name: "@repo/unassigned" },
    });
    expect(
      collectWorkspaceLayerErrors(packages, { tiers, allowlist: {} }),
    ).toEqual([
      "workspace packages/unassigned has no tier assignment in WORKSPACE_TIERS",
      "stale workspace tier entry packages/removed: workspace does not exist in package.json; remove it from WORKSPACE_TIERS",
    ]);
  });

  test("passes with zero errors against the live monorepo workspace graph", async () => {
    const RootSchema = z.object({ workspaces: z.array(z.string()) }).loose();
    const ManifestSchema = z
      .object({
        name: z.string().optional(),
        dependencies: z.record(z.string(), z.string()).optional(),
        peerDependencies: z.record(z.string(), z.string()).optional(),
      })
      .loose();
    const repoRoot = path.resolve(import.meta.dir, "../../..");
    const rootPkg = RootSchema.parse(
      await Bun.file(`${repoRoot}/package.json`).json(),
    );
    const packages = new Map<string, WorkspacePackageManifest>();
    for (const dir of rootPkg.workspaces) {
      const manifest = ManifestSchema.parse(
        await Bun.file(`${repoRoot}/${dir}/package.json`).json(),
      );
      packages.set(dir, manifest);
    }
    expect(
      collectWorkspaceLayerErrors(packages, {
        tiers: WORKSPACE_TIERS,
        allowlist: WORKSPACE_LAYER_ALLOWLIST,
      }),
    ).toEqual([]);
  });
});
