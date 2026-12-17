import { lstat } from "node:fs/promises";
import path from "node:path";
import { run } from "../../lib/run.ts";
import { checkMergeConflicts } from "../../checks/check-merge-conflicts.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..", "..");

export function parseChangedPaths(output: string): string[] {
  return output.split("\0").filter((file) => file !== "");
}

export function needsLockfileCheck(files: readonly string[]): boolean {
  return files.some(
    (file) =>
      file === "bun.lock" ||
      file === "package.json" ||
      file.endsWith("/package.json"),
  );
}

async function runOxfmtListDifferent(
  files: readonly string[],
): Promise<{ exitCode: number; stdout: string }> {
  const child = Bun.spawn(
    [
      "bunx",
      "--no-install",
      "oxfmt",
      "--list-different",
      "--no-error-on-unmatched-pattern",
      "--",
      ...files,
    ],
    {
      cwd: REPO_ROOT,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    },
  );
  const [exitCode, stdout] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
  ]);
  return { exitCode, stdout };
}

export async function checkDraftFormatting(
  files: readonly string[],
): Promise<void> {
  const regularFiles: string[] = [];
  for (const file of files) {
    const status = await lstat(file);
    if (status.isFile()) regularFiles.push(file);
  }
  if (regularFiles.length === 0) return;

  const result = await runOxfmtListDifferent(regularFiles);
  if (result.exitCode === 0) return;

  if (result.exitCode === 1) {
    const unformatted = result.stdout
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "");
    throw new Error(
      `Formatting required:\n${(unformatted.length > 0 ? unformatted : regularFiles).join("\n")}`,
    );
  }

  // Parser errors can include source snippets. Probe individually and report
  // the failing file path only.
  for (const file of regularFiles) {
    const single = await runOxfmtListDifferent([file]);
    if (single.exitCode !== 0 && single.exitCode !== 1) {
      throw new Error(`Could not check formatting: ${file}`);
    }
  }
  throw new Error(`Could not check formatting: ${regularFiles.join(", ")}`);
}

export async function draftPreflight(base: string): Promise<void> {
  if (!/^[a-f\d]{40}$/u.test(base))
    throw new Error("Draft preflight requires a full merge-base commit");
  await run(["git", "merge-base", "--is-ancestor", base, "HEAD"]);
  // Scan the full proposed history, including credentials later removed from
  // the final tree. Redaction applies before any scanner output reaches logs.
  await run([
    "gitleaks",
    "git",
    "--redact",
    "--no-banner",
    `--log-opts=${base}..HEAD`,
  ]);
  const changed = await run(
    ["git", "diff", "--name-only", "--diff-filter=ACMRT", "-z", base, "HEAD"],
    {
      capture: true,
      echoCapturedStdout: false,
    },
  );
  const files = parseChangedPaths(changed.stdout);
  if (needsLockfileCheck(files)) {
    await run([
      "bun",
      "install",
      "--frozen-lockfile",
      "--dry-run",
      "--ignore-scripts",
    ]);
  }
  if (files.length > 0) await checkMergeConflicts(files);
  await checkDraftFormatting(files);
  console.log(
    `Draft preflight passed for ${files.length.toString()} changed files; full verification runs when ready for review.`,
  );
}

if (import.meta.main) {
  const base = Bun.argv[2];
  if (base === undefined) throw new Error("Draft merge base is required");
  await draftPreflight(base);
}
