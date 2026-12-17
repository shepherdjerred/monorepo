#!/usr/bin/env bun

/**
 * Quality ratchet — tracks lint/type suppressions per-file so they are not fungible.
 *
 * Each suppression is pinned to a specific file. You cannot add a new suppression
 * in one file by removing one from another. Any new suppression in an unallowed
 * file (or exceeding the allowed count in an existing file) fails the check.
 */

import { z } from "zod";

const countMap = z.record(z.string(), z.number());
const BaselineSchema = z.object({
  "eslint-disable": countMap,
  "ts-suppressions": countMap,
  "rust-allow": countMap,
  "prettier-ignore": countMap,
  "test-skips": countMap,
  "placeholder-assertions": countMap,
});
type Baseline = z.infer<typeof BaselineSchema>;

type GrepRule = {
  key: keyof Baseline;
  pattern: string;
  searchPaths: string[];
  includes: string[];
  /** Directory names to pass to --exclude-dir */
  excludeDirs: string[];
  /** Path substrings to filter from output (for paths like /generated/ that --exclude-dir can't handle) */
  excludePathPatterns: string[];
};

export const QUALITY_RATCHET_EXCLUDED_DIRECTORIES = [
  "node_modules",
  "dist",
  "archive",
  "discord-video-stream",
  "target",
  // Storybook's bundled output. Gitignored, but a local build leaves it in the
  // working tree, and its vendored runtime carries dozens of eslint-disable
  // comments that are not this repository's suppressions.
  "storybook-static",
];

const RULES: GrepRule[] = [
  {
    key: "eslint-disable",
    pattern: String.raw`(?:^\s*|\s)(//|/\*)\s*(eslint|oxlint)-disable`,
    searchPaths: ["packages/"],
    includes: ["*.ts", "*.tsx", "*.js", "*.jsx", "*.astro"],
    excludeDirs: QUALITY_RATCHET_EXCLUDED_DIRECTORIES,
    excludePathPatterns: ["/generated/"],
  },
  {
    key: "ts-suppressions",
    pattern: String.raw`^\s*//\s*@ts-(expect-error|ignore|nocheck)`,
    searchPaths: ["packages/"],
    includes: ["*.ts", "*.tsx", "!*.test-d.ts"],
    excludeDirs: QUALITY_RATCHET_EXCLUDED_DIRECTORIES,
    excludePathPatterns: ["/generated/"],
  },
  {
    key: "rust-allow",
    pattern: String.raw`#!?\[allow\(`,
    searchPaths: ["packages/"],
    includes: ["*.rs"],
    excludeDirs: QUALITY_RATCHET_EXCLUDED_DIRECTORIES,
    excludePathPatterns: [],
  },
  {
    key: "prettier-ignore",
    pattern: String.raw`^\s*(//|/\*)\s*(prettier|oxfmt)-ignore`,
    searchPaths: ["packages/"],
    includes: ["*.ts", "*.tsx", "*.js", "*.jsx", "*.css", "*.json"],
    excludeDirs: QUALITY_RATCHET_EXCLUDED_DIRECTORIES,
    excludePathPatterns: [],
  },
  {
    // Unconditional test skips. Conditional gating via `skipIf(expr)` is
    // fine and deliberately NOT matched here (repo rule: never skip tests).
    key: "test-skips",
    pattern: String.raw`(test|describe|it)\.skip\(`,
    searchPaths: ["packages/", "scripts/"],
    includes: ["*.ts", "*.tsx"],
    excludeDirs: QUALITY_RATCHET_EXCLUDED_DIRECTORIES,
    excludePathPatterns: [],
  },
  {
    // Assertions that assert nothing specific. Prefer toBe/toEqual/
    // toBeDefined/toBeNull with a real expected value.
    key: "placeholder-assertions",
    pattern: String.raw`expect\(true\)\.toBe\(true\)|toBeTruthy\(\)|toBeFalsy\(\)`,
    searchPaths: ["packages/", "scripts/"],
    includes: ["*.ts", "*.tsx"],
    excludeDirs: QUALITY_RATCHET_EXCLUDED_DIRECTORIES,
    excludePathPatterns: [],
  },
];

export function suppressionPath(line: string): string | undefined {
  const match = /^(.*?):\d+:/u.exec(line);
  return match?.[1]?.replaceAll("\\", "/");
}

export async function grepSuppressions(
  rule: GrepRule,
  cwd?: string,
): Promise<Map<string, number>> {
  const includeArgs = rule.includes.flatMap((glob) => ["--glob", glob]);
  const excludeDirArgs = rule.excludeDirs.flatMap((directory) => [
    "--glob",
    `!**/${directory}/**`,
  ]);
  const process = Bun.spawn(
    [
      "rg",
      "--line-number",
      "--with-filename",
      "--color=never",
      "--hidden",
      "--no-ignore",
      "--regexp",
      rule.pattern,
      ...includeArgs,
      ...excludeDirArgs,
      "--glob",
      "!packages/scout-for-lol/storybook-site/**",
      ...rule.searchPaths,
    ],
    {
      stdout: "pipe",
      stderr: "pipe",
      ...(cwd === undefined ? {} : { cwd }),
      windowsHide: true,
    },
  );
  const [result, stderr, exitCode] = await Promise.all([
    new Response(process.stdout).text(),
    new Response(process.stderr).text(),
    process.exited,
  ]);
  if (exitCode !== 0 && exitCode !== 1) {
    throw new Error(
      `rg failed for ${rule.key} (exit ${String(exitCode)}): ${stderr.trim()}`,
    );
  }

  const counts = new Map<string, number>();

  for (const line of result.split("\n")) {
    if (line.trim() === "") continue;
    const file = suppressionPath(line);
    if (file === undefined) continue;

    // Filter out paths matching exclude patterns
    if (rule.excludePathPatterns.some((p) => file.includes(p))) continue;

    counts.set(file, (counts.get(file) ?? 0) + 1);
  }

  return counts;
}

export const SUPPRESSION_FILE_NAMES = new Set([
  "oxlint-suppressions.json",
  "eslint-suppressions.json",
]);

export async function findSuppressionFiles(cwd?: string): Promise<string[]> {
  const excludeDirArgs = [
    ...QUALITY_RATCHET_EXCLUDED_DIRECTORIES,
    "sandbox",
  ].flatMap((directory) => ["--glob", `!**/${directory}/**`]);
  const proc = Bun.spawn(
    [
      "rg",
      "--files",
      "--hidden",
      "--no-ignore",
      "--glob",
      "*oxlint-suppressions.json",
      "--glob",
      "*eslint-suppressions.json",
      ...excludeDirArgs,
    ],
    {
      stdout: "pipe",
      stderr: "pipe",
      ...(cwd === undefined ? {} : { cwd }),
      windowsHide: true,
    },
  );
  const [result, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (exitCode !== 0 && exitCode !== 1) {
    throw new Error(
      `rg failed scanning suppression files (exit ${String(exitCode)}): ${stderr.trim()}`,
    );
  }
  return result
    .split("\n")
    .map((line) => line.trim().replaceAll("\\", "/"))
    .filter((file) => {
      if (file === "") return false;
      const base = file.split("/").at(-1) ?? file;
      return SUPPRESSION_FILE_NAMES.has(base);
    })
    .sort();
}

async function checkRuleAgainstBaseline(
  rule: GrepRule,
  allowed: Readonly<Record<string, number>>,
  summaryLines: string[],
): Promise<boolean> {
  const current = await grepSuppressions(rule);
  const allowedTotal = Object.values(allowed).reduce((a, b) => a + b, 0);
  const currentTotal = [...current.values()].reduce((a, b) => a + b, 0);
  summaryLines.push(
    `  ${rule.key}: ${String(currentTotal)} / ${String(allowedTotal)} allowed`,
  );

  let failed = false;
  // Check for suppressions in files not in the allowlist
  for (const [file, count] of current) {
    const allowedForFile = allowed[file];
    if (allowedForFile === undefined) {
      console.error(
        `FAIL: ${rule.key} found in unallowed file: ${file} (${String(count)} occurrences)`,
      );
      failed = true;
    } else if (count > allowedForFile) {
      console.error(
        `FAIL: ${rule.key} count increased in ${file} (${String(count)} > ${String(allowedForFile)} allowed)`,
      );
      failed = true;
    }
  }

  // Fail if an allowed file has fewer suppressions than allowed (ratchet must be tightened)
  for (const [file, allowedCount] of Object.entries(allowed)) {
    const actualCount = current.get(file) ?? 0;
    if (actualCount === 0) {
      console.error(
        `FAIL: ${file} has 0 ${rule.key} suppressions but ${String(allowedCount)} allowed — remove from allowlist`,
      );
      failed = true;
    } else if (actualCount < allowedCount) {
      console.error(
        `FAIL: ${file} has ${String(actualCount)} ${rule.key} suppressions but ${String(allowedCount)} allowed — tighten to ${String(actualCount)}`,
      );
      failed = true;
    }
  }
  return failed;
}

async function main() {
  const baselineText = await Bun.file(".quality-baseline.json").text();
  const baseline: Baseline = BaselineSchema.parse(JSON.parse(baselineText));

  let failed = false;
  const summaryLines: string[] = [];

  const suppressionFiles = await findSuppressionFiles();
  summaryLines.push(
    `  suppression-files: ${String(suppressionFiles.length)} / 0 allowed`,
  );
  for (const file of suppressionFiles) {
    console.error(
      `FAIL: file-based lint suppression baseline is banned: ${file}`,
    );
    failed = true;
  }

  for (const rule of RULES) {
    if (
      await checkRuleAgainstBaseline(rule, baseline[rule.key], summaryLines)
    ) {
      failed = true;
    }
  }

  console.log("Suppression counts (current / allowed):");
  for (const line of summaryLines) {
    console.log(line);
  }

  if (failed) {
    console.error(
      "\nQuality ratchet failed. If suppressions were intentionally added,\n" +
        "update the per-file allowlist in .quality-baseline.json.",
    );
    process.exit(1);
  }

  console.log("\nQuality ratchet passed");
}

if (import.meta.main) {
  await main();
}
