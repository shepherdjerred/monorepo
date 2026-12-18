#!/usr/bin/env bun

/**
 * Suppression gate: every way of silencing a check, in every language, may
 * not grow in any file.
 *
 * The rules and the per-file baseline are the quality ratchet's
 * (`scripts/tools/quality-ratchet-rules.ts`, `.quality-baseline.json`), so the
 * commit hook and CI judge the same thing. As a pre-commit hook it judges the
 * staged files; with `--ci` it judges the whole tracked tree, so a commit made
 * with `--no-verify` still fails in CI.
 *
 * It also holds the Temporal Mail boundary: only the shared report sender may
 * call `sendMailEmail`.
 */

import { run } from "../lib/run.ts";
import { BASELINE_FILE, judgeTree } from "../tools/quality-ratchet.ts";

const MAIL_BOUNDARY_FILES = new Set([
  "packages/temporal/src/activities/reports/report-delivery.ts",
  "packages/temporal/src/shared/infra/mail.test.ts",
  "packages/temporal/src/shared/infra/mail.ts",
]);

export function isMailBoundaryViolation(
  path: string,
  contents: string,
): boolean {
  const normalizedPath = path.replaceAll("\\", "/");
  return (
    contents.includes("sendMailEmail") &&
    !MAIL_BOUNDARY_FILES.has(normalizedPath)
  );
}

async function checkMailBoundary(): Promise<void> {
  const violations: string[] = [];
  const glob = new Bun.Glob("packages/temporal/src/**/*.ts");
  for await (const path of glob.scan({ cwd: ".", onlyFiles: true })) {
    if (isMailBoundaryViolation(path, await Bun.file(path).text())) {
      violations.push(path);
    }
  }
  if (violations.length > 0) {
    throw new Error(
      `Direct Mail delivery is restricted to the shared report sender: ${violations.join(", ")}`,
    );
  }
}

/** Staged paths, including deletions, so a removed file's entry is judged too. */
export function parseStagedNames(output: string): Set<string> {
  return new Set(output.split("\0").filter((path) => path !== ""));
}

async function stagedFiles(): Promise<Set<string>> {
  const result = await run(
    ["git", "diff", "--cached", "--name-only", "--no-renames", "-z"],
    { capture: true, echoCapturedStdout: false },
  );
  return parseStagedNames(result.stdout);
}

export function reportFailures(failures: readonly string[]): string[] {
  return [
    "Code quality suppressions changed:\n",
    ...failures.map((failure) => `  ${failure}`),
    "",
    "Fix the underlying issue instead of silencing the check. A deliberate",
    `exception is a per-file entry in ${BASELINE_FILE}, reviewed in the pull`,
    "request; a file that lost suppressions must have its entry tightened.",
  ];
}

async function main(): Promise<void> {
  console.log("Checking code quality suppressions...\n");
  await checkMailBoundary();

  const wholeTree = process.argv.includes("--ci");
  const only = wholeTree ? undefined : await stagedFiles();
  if (only?.size === 0) {
    console.log("No staged changes to check");
    return;
  }

  const { failures } = await judgeTree(only);
  if (failures.length === 0) {
    console.log(
      wholeTree
        ? "No suppression grew anywhere in the tracked tree"
        : "No suppression grew in the staged files",
    );
    return;
  }
  for (const line of reportFailures(failures)) console.error(line);
  process.exit(1);
}

if (import.meta.main) {
  await main();
}
