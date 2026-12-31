import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

import {
  BASELINE_FILE,
  collectErrors,
  formatBaseline,
  readRootWorkspaceConfig,
  runWriteShrink,
  scanLiveAlignment,
} from "./check-dep-alignment.ts";

const REPO_ROOT = fileURLToPath(new URL("../../..", import.meta.url)).replace(
  /[\\/]+$/u,
  "",
);

async function makeTempRepo(
  files: Readonly<Record<string, unknown>>,
): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "check-dep-alignment-"));
  for (const [relativePath, content] of Object.entries(files)) {
    const serialized =
      typeof content === "string" ? content : JSON.stringify(content, null, 2);
    await Bun.write(path.join(dir, relativePath), serialized);
  }
  return dir;
}

async function writeLiveBaseline(dir: string): Promise<void> {
  const { snapshot } = await scanLiveAlignment(dir);
  await Bun.write(path.join(dir, BASELINE_FILE), formatBaseline(snapshot));
}

async function writeManifest(
  dir: string,
  workspace: string,
  manifest: Readonly<Record<string, unknown>>,
): Promise<void> {
  await Bun.write(
    path.join(dir, workspace, "package.json"),
    JSON.stringify(manifest),
  );
}

describe("readRootWorkspaceConfig", () => {
  test("reads array workspaces with top-level catalog", () => {
    const config = readRootWorkspaceConfig(
      JSON.stringify({
        workspaces: ["packages/a", "packages/b"],
        catalog: { zod: "^4.4.3" },
      }),
    );
    expect(config.patterns).toEqual(["packages/a", "packages/b"]);
    expect(config.catalog).toEqual({ zod: "^4.4.3" });
  });

  test("reads object workspaces with nested workspaces.catalog", () => {
    const config = readRootWorkspaceConfig(
      JSON.stringify({
        workspaces: {
          packages: ["packages/*"],
          catalog: { react: "19.3.1" },
        },
      }),
    );
    expect(config.patterns).toEqual(["packages/*"]);
    expect(config.catalog).toEqual({ react: "19.3.1" });
  });
});

describe("check-dep-alignment", () => {
  test("rejects a new workspace using the old trace SDK even without divergent specs", async () => {
    const dir = await makeTempRepo({
      "package.json": { workspaces: ["packages/*"] },
      "packages/new/package.json": {
        dependencies: { "@opentelemetry/sdk-trace-base": "^2.12.1" },
      },
    });
    try {
      expect(await collectErrors(dir)).toEqual([
        expect.stringContaining(
          "packages/new/package.json#dependencies still declares @opentelemetry/sdk-trace-base",
        ),
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("passes when cataloged deps use catalog: and shared deps share one spec", async () => {
    const dir = await makeTempRepo({
      "package.json": {
        workspaces: ["packages/a", "packages/b"],
        catalog: { zod: "^4.4.3" },
      },
      "packages/a/package.json": {
        dependencies: {
          zod: "catalog:",
          "@internal/b": "workspace:*",
          remeda: "^2.33.7",
        },
      },
      "packages/b/package.json": {
        dependencies: {
          zod: "catalog:",
          remeda: "^2.33.7",
        },
      },
    });

    try {
      expect(await collectErrors(dir)).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("fails when a workspace uses a non-catalog spec for a cataloged dependency", async () => {
    const dir = await makeTempRepo({
      "package.json": {
        workspaces: ["packages/a"],
        catalog: { zod: "^4.4.3" },
      },
      "packages/a/package.json": {
        dependencies: {
          zod: "^4.4.3",
        },
      },
    });

    try {
      const errors = await collectErrors(dir);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toContain('[catalog] "zod"');
      expect(errors[0]).toContain('instead of "catalog:"');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("fails when two workspaces declare divergent specs for a shared dependency", async () => {
    const dir = await makeTempRepo({
      "package.json": {
        workspaces: ["packages/a", "packages/b"],
        catalog: {},
      },
      "packages/a/package.json": {
        dependencies: {
          remeda: "^2.21.2",
        },
      },
      "packages/b/package.json": {
        dependencies: {
          remeda: "^2.33.7",
        },
      },
    });

    try {
      const errors = await collectErrors(dir);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toContain('[divergent] "remeda"');
      expect(errors[0]).toContain("^2.21.2");
      expect(errors[0]).toContain("^2.33.7");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("allows baselined entries but fails when a new workspace joins or a baseline entry becomes stale", async () => {
    const dir = await makeTempRepo({
      "package.json": {
        workspaces: ["packages/a", "packages/b", "packages/c"],
        catalog: { zod: "^4.4.3" },
      },
      "packages/a/package.json": {
        dependencies: {
          zod: "^4.4.3",
          remeda: "^2.21.2",
        },
      },
      "packages/b/package.json": {
        dependencies: {
          zod: "catalog:",
          remeda: "^2.33.7",
        },
      },
      "packages/c/package.json": {
        dependencies: {
          zod: "catalog:",
        },
      },
    });

    try {
      await writeLiveBaseline(dir);
      expect(await collectErrors(dir)).toEqual([]);

      // Adding a new workspace to an already-baselined divergent dep fails.
      await writeManifest(dir, "packages/c", {
        dependencies: {
          zod: "catalog:",
          remeda: "^2.33.7",
        },
      });
      const expansionErrors = await collectErrors(dir);
      expect(
        expansionErrors.some(
          (error) =>
            error.includes('[divergent] "remeda"') &&
            error.includes("packages/c/package.json#dependencies"),
        ),
      ).toBe(true);

      // Converging packages/a onto catalog: and remeda ^2.33.7 makes the
      // baseline stale, which must fail until shrunk.
      await Bun.write(
        path.join(dir, "packages/a/package.json"),
        JSON.stringify({
          dependencies: {
            zod: "catalog:",
            remeda: "^2.33.7",
          },
        }),
      );
      await Bun.write(
        path.join(dir, "packages/c/package.json"),
        JSON.stringify({
          dependencies: {
            zod: "catalog:",
          },
        }),
      );
      const staleErrors = await collectErrors(dir);
      expect(
        staleErrors.some((error) =>
          error.includes('[stale baseline] nonCatalogUsages["zod"]'),
        ),
      ).toBe(true);
      expect(
        staleErrors.some((error) =>
          error.includes('[stale baseline] divergentSpecs["remeda"]'),
        ),
      ).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("the live repo passes", async () => {
    expect(await collectErrors(REPO_ROOT)).toEqual([]);
  });
});

describe("check-dep-alignment incremental convergence", () => {
  test("allows existing baselined consumers to converge onto a surviving spec and shrink cleanly", async () => {
    const dir = await makeTempRepo({
      "package.json": {
        workspaces: ["packages/a", "packages/b", "packages/c", "packages/d"],
        catalog: {},
      },
      "packages/a/package.json": {
        devDependencies: { "@astrojs/check": "^0.9.4" },
      },
      "packages/b/package.json": {
        devDependencies: { "@astrojs/check": "^0.9.6" },
      },
      "packages/c/package.json": {
        devDependencies: { "@astrojs/check": "^0.9.10" },
      },
      "packages/d/package.json": {
        devDependencies: {},
      },
    });

    try {
      await writeLiveBaseline(dir);
      expect(await collectErrors(dir)).toEqual([]);

      // Move existing baselined consumer packages/a from ^0.9.4 onto surviving ^0.9.10.
      await writeManifest(dir, "packages/a", {
        devDependencies: { "@astrojs/check": "^0.9.10" },
      });

      const convergenceErrors = await collectErrors(dir);
      expect(convergenceErrors.length).toBeGreaterThan(0);
      expect(
        convergenceErrors.every((error) =>
          error.startsWith("[stale baseline]"),
        ),
      ).toBe(true);

      // --write-shrink accepts incremental convergence and shrinks the baseline.
      expect(await runWriteShrink(dir)).toBe(0);
      expect(await collectErrors(dir)).toEqual([]);

      // A genuinely new consumer joining the surviving spec is still rejected.
      await writeManifest(dir, "packages/d", {
        devDependencies: { "@astrojs/check": "^0.9.10" },
      });
      const newConsumerErrors = await collectErrors(dir);
      expect(
        newConsumerErrors.some(
          (error) =>
            error.includes('[divergent] "@astrojs/check"') &&
            error.includes("packages/d/package.json#devDependencies"),
        ),
      ).toBe(true);
      expect(await runWriteShrink(dir)).toBe(1);

      // Moving an existing consumer onto a brand-new spec is also still rejected.
      await writeManifest(dir, "packages/d", { devDependencies: {} });
      await writeManifest(dir, "packages/b", {
        devDependencies: { "@astrojs/check": "^0.9.99" },
      });
      const newSpecErrors = await collectErrors(dir);
      expect(
        newSpecErrors.some((error) =>
          error.includes('gained a new divergent spec "^0.9.99"'),
        ),
      ).toBe(true);
      expect(await runWriteShrink(dir)).toBe(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
