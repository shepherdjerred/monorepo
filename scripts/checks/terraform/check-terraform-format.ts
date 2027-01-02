#!/usr/bin/env bun
/**
 * Checks Terraform / OpenTofu HCL formatting across every tracked `.tf`,
 * `.tfvars`, and non-lock `.hcl` file outside `sandbox/`.
 *
 * Uses `tofu fmt -check -diff` from the pinned `opentofu` toolchain in
 * `.mise.toml` (already installed in CI and dev environments).
 *
 *   bun run check-terraform-format
 */

import path from "node:path";

import { runAllowExit } from "../../lib/run.ts";
import { trackedExistingFiles } from "../../lib/tracked-files.ts";
import { extensionOf } from "../../tools/quality-ratchet-files.ts";
import {
  type FileCheckResult,
  REPO_ROOT,
  reportFileCheckResult,
} from "../lib/file-content-check.ts";

const TERRAFORM_EXTENSIONS: ReadonlySet<string> = new Set([
  "tf",
  "tfvars",
  "hcl",
]);

/** True when `filePath` is a tracked Terraform/HCL file that `tofu fmt` checks. */
export function isTerraformFormatCandidate(filePath: string): boolean {
  if (filePath.startsWith("sandbox/")) return false;
  if (path.basename(filePath) === ".terraform.lock.hcl") return false;
  const extension = extensionOf(filePath);
  return extension !== undefined && TERRAFORM_EXTENSIONS.has(extension);
}

/** Run `tofu fmt -check -diff` across `files` and report any formatting diffs or errors. */
export async function checkTerraformFiles(
  files: readonly string[],
  rootDir = REPO_ROOT,
): Promise<FileCheckResult> {
  const failures: string[] = [];
  for (const file of files) {
    const fullPath = path.isAbsolute(file) ? file : path.join(rootDir, file);
    const { exitCode, stdout, stderr } = await runAllowExit(
      ["tofu", "fmt", "-check", "-diff", "-no-color", fullPath],
      {
        capture: true,
        echoCapturedStdout: false,
      },
    );
    if (exitCode !== 0) {
      const detail = `${stdout}${stderr}`.trim();
      failures.push(
        detail.length > 0
          ? `${file}:\n${detail}`
          : `${file}: tofu fmt exited ${exitCode.toString()}`,
      );
    }
  }
  return { checked: files.length, failures };
}

export async function runCli(
  cliFiles: readonly string[],
  rootDir = REPO_ROOT,
  io?: {
    readonly log: (line: string) => void;
    readonly error: (line: string) => void;
  },
  trackedFiles?: readonly string[],
): Promise<number> {
  let files: readonly string[];
  if (cliFiles.length > 0) {
    files = cliFiles;
  } else {
    const tracked = trackedFiles ?? (await trackedExistingFiles());
    files = tracked
      .filter((file) => isTerraformFormatCandidate(file))
      .toSorted();
    if (files.length === 0) {
      throw new Error(
        "check-terraform-format: no Terraform files found; the discovery rules are broken",
      );
    }
  }

  const result = await checkTerraformFiles(files, rootDir);
  return reportFileCheckResult("check-terraform-format", result, {
    fixHint: "Fix with `tofu fmt <file>`.",
    ...(io === undefined ? {} : { io }),
  });
}

if (import.meta.main) {
  process.exit(await runCli(process.argv.slice(2)));
}
