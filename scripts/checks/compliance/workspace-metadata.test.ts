import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { findComplianceErrors } from "../compliance-check.ts";
import { collectWorkspaceMetadataErrors } from "./workspace-metadata.ts";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "workspace-metadata-"));
});

afterEach(async () => {
  await rm(root, { force: true, recursive: true });
});

async function writeText(relativePath: string, content: string): Promise<void> {
  const fullPath = path.join(root, relativePath);
  await mkdir(path.dirname(fullPath), { recursive: true });
  await Bun.write(fullPath, content);
}

describe("collectWorkspaceMetadataErrors", () => {
  test("passes when packages/README.md, workspace READMEs, and ESM type are compliant", async () => {
    await writeText(
      "packages/README.md",
      "| [alpha](alpha/) | Alpha |\n| [docs/wiki](docs/wiki/) | Wiki |\n| [go-tool](go-tool/) | Go tool |\n",
    );
    await writeText("packages/alpha/README.md", "# alpha\n");
    await writeText("packages/alpha/tsconfig.json", "{}");
    await writeText("packages/docs/wiki/README.md", "# wiki\n");
    await writeText("packages/docs/wiki/src/index.ts", "export const x = 1;\n");
    await writeText("packages/go-tool/README.md", "# go-tool\n");
    await writeText("packages/go-tool/main.go", "package main\n");

    const packages = new Map([
      ["packages/alpha", { type: "module" }],
      ["packages/docs/wiki", { type: "module" }],
      ["packages/go-tool", {}],
    ]);

    expect(await collectWorkspaceMetadataErrors(root, packages)).toEqual([]);
  });

  test("ignores ghost package directories containing only ignored build or install artifacts", async () => {
    await writeText("packages/README.md", "| [alpha](alpha/) | Alpha |\n");
    await writeText("packages/alpha/README.md", "# alpha\n");
    await mkdir(path.join(root, "packages/renamed-away/node_modules/pkg"), {
      recursive: true,
    });
    await mkdir(path.join(root, "packages/empty-ghost"), { recursive: true });

    const packages = new Map([["packages/alpha", { type: "module" }]]);

    expect(await collectWorkspaceMetadataErrors(root, packages)).toEqual([]);
  });

  test("fails when packages/README.md omits a top-level package or lists a deleted one", async () => {
    await writeText(
      "packages/README.md",
      "| [alpha](alpha/) | Alpha |\n| [deleted](deleted/) | Gone |\n",
    );
    await writeText("packages/alpha/README.md", "# alpha\n");
    await writeText("packages/unlisted/README.md", "# unlisted\n");

    const packages = new Map([
      ["packages/alpha", { type: "module" }],
      ["packages/unlisted", { type: "module" }],
    ]);

    expect(await collectWorkspaceMetadataErrors(root, packages)).toEqual([
      "packages/README.md is missing an entry for packages/unlisted",
      "packages/README.md lists non-existent package packages/deleted",
    ]);
  });

  test("fails when a workspace README.md is missing or empty", async () => {
    await writeText(
      "packages/README.md",
      "| [missing](missing/) | Missing |\n| [blank](blank/) | Blank |\n",
    );
    await mkdir(path.join(root, "packages/missing"), { recursive: true });
    await writeText("packages/blank/README.md", "   \n  ");

    const packages = new Map([
      ["packages/missing", { type: "module" }],
      ["packages/blank", { type: "module" }],
    ]);

    expect(await collectWorkspaceMetadataErrors(root, packages)).toEqual([
      "packages/blank/README.md is empty",
      "packages/missing/README.md is missing",
    ]);
  });

  test("fails when a JS/TS workspace omits type: module and flags stale allowlist entries", async () => {
    await writeText(
      "packages/README.md",
      "| [cjs](cjs/) | CJS |\n| [migrated](migrated/) | Migrated |\n",
    );
    await writeText("packages/cjs/README.md", "# cjs\n");
    await writeText("packages/cjs/src/index.ts", "export const a = 1;\n");
    await writeText("packages/migrated/README.md", "# migrated\n");
    await writeText("packages/migrated/tsconfig.json", "{}");

    const packages = new Map([
      ["packages/cjs", {}],
      ["packages/migrated", { type: "module" }],
    ]);

    expect(
      await collectWorkspaceMetadataErrors(
        root,
        packages,
        new Set(["packages/migrated"]),
      ),
    ).toEqual([
      'packages/cjs/package.json must declare "type": "module"',
      "stale CJS workspace allowlist entry packages/migrated: remove it from CJS_WORKSPACE_ALLOWLIST",
    ]);
  });

  test("compliance-check fails on negative fixtures for README, inventory, and type: module", async () => {
    await writeText(
      "package.json",
      JSON.stringify({ workspaces: ["packages/bad", "scripts"] }),
    );
    await writeText("scripts/package.json", JSON.stringify({ type: "module" }));
    await writeText("scripts/README.md", "# scripts\n");
    await writeText(
      "scripts/ci-test-manifest.json",
      JSON.stringify({
        $schema: "./ci-test-manifest.schema.json",
        version: 2,
        testlessWorkspaces: [],
        separateTests: [],
      }),
    );
    await writeText("packages/README.md", "| [ghost](ghost/) | Ghost |\n");
    await writeText(
      "packages/bad/package.json",
      JSON.stringify({
        name: "bad",
        scripts: {
          build: "bun build src/index.ts",
          test: "bun test",
          lint: "oxlint-run . --max-warnings=0",
          typecheck:
            "PATH=node_modules/@typescript/native/bin:$PATH tsc --noEmit",
        },
        devDependencies: { "@typescript/native": "npm:typescript@7.0.2" },
      }),
    );
    await writeText("packages/bad/src/index.ts", "export const x = 1;\n");

    const errors = await findComplianceErrors(root);
    expect(errors).toContain(
      "packages/README.md is missing an entry for packages/bad",
    );
    expect(errors).toContain(
      "packages/README.md lists non-existent package packages/ghost",
    );
    expect(errors).toContain("packages/bad/README.md is missing");
    expect(errors).toContain(
      'packages/bad/package.json must declare "type": "module"',
    );
  });
});
