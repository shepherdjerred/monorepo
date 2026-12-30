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
      const { snapshot } = await scanLiveAlignment(dir);
      await Bun.write(path.join(dir, BASELINE_FILE), formatBaseline(snapshot));
      expect(await collectErrors(dir)).toEqual([]);

      // Adding a new workspace to an already-baselined divergent dep fails.
      await Bun.write(
        path.join(dir, "packages/c/package.json"),
        JSON.stringify({
          dependencies: {
            zod: "catalog:",
            remeda: "^2.33.7",
          },
        }),
      );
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
