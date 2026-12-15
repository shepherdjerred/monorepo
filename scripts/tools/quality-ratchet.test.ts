import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import {
  findSuppressionFiles,
  grepSuppressions,
  QUALITY_RATCHET_EXCLUDED_DIRECTORIES,
  suppressionPath,
} from "./quality-ratchet.ts";

test("scans source and excludes only Scout's generated Storybook site", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "quality-ratchet-"));
  try {
    for (const file of [
      "packages/scout-for-lol/storybook-site/generated.js",
      "packages/scout-for-lol/storybook-static/generated.js",
      "packages/scout-for-lol/node_modules/lib/generated.js",
      "packages/scout-for-lol/src/source.js",
      "packages/other/storybook-site/source.js",
    ]) {
      await mkdir(path.dirname(path.join(root, file)), { recursive: true });
      await writeFile(path.join(root, file), "// eslint-disable-next-line\n");
    }
    const matches = await grepSuppressions(
      {
        key: "eslint-disable",
        pattern: "eslint-disable",
        searchPaths: ["packages/"],
        includes: ["*.js"],
        excludeDirs: QUALITY_RATCHET_EXCLUDED_DIRECTORIES,
        excludePathPatterns: [],
      },
      root,
    );
    expect([...matches.keys()].sort()).toEqual([
      "packages/other/storybook-site/source.js",
      "packages/scout-for-lol/src/source.js",
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("normalizes Windows paths without mistaking the drive colon for the line number", () => {
  expect(
    suppressionPath(String.raw`packages\scout-for-lol\src\file.ts:17:match`),
  ).toBe("packages/scout-for-lol/src/file.ts");
  expect(suppressionPath(String.raw`C:\work\file.ts:4:match`)).toBe(
    "C:/work/file.ts",
  );
});

test("detects banned oxlint-suppressions.json and eslint-suppressions.json files", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "quality-ratchet-files-"));
  try {
    for (const file of [
      "packages/demo/oxlint-suppressions.json",
      "scripts/eslint-suppressions.json",
      "sandbox/legacy/eslint-suppressions.json",
      "packages/demo/node_modules/pkg/oxlint-suppressions.json",
    ]) {
      await mkdir(path.dirname(path.join(root, file)), { recursive: true });
      await writeFile(path.join(root, file), "{}\n");
    }
    expect(await findSuppressionFiles(root)).toEqual([
      "packages/demo/oxlint-suppressions.json",
      "scripts/eslint-suppressions.json",
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("exempts compile-time .test-d.ts type tests from ts-suppressions while catching .ts files", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "quality-ratchet-testd-"));
  try {
    const directive = ["// ", "@ts", "-expect-error negative\n"].join("");
    for (const file of [
      "packages/demo/test/client.test-d.ts",
      "packages/demo/src/client.ts",
    ]) {
      await mkdir(path.dirname(path.join(root, file)), { recursive: true });
      await writeFile(path.join(root, file), directive);
    }
    const matches = await grepSuppressions(
      {
        key: "ts-suppressions",
        pattern: String.raw`^\s*//\s*@ts-(expect-error|ignore|nocheck)`,
        searchPaths: ["packages/"],
        includes: ["*.ts", "*.tsx", "!*.test-d.ts"],
        excludeDirs: QUALITY_RATCHET_EXCLUDED_DIRECTORIES,
        excludePathPatterns: ["/generated/"],
      },
      root,
    );
    expect([...matches.keys()]).toEqual(["packages/demo/src/client.ts"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
