#!/usr/bin/env bun
/**
 * Validates TOML syntax across every tracked `.toml` file outside `sandbox/`.
 *
 * Uses Bun's built-in `Bun.TOML.parse` so the check is pure TypeScript,
 * deterministic across macOS, Linux, and Windows, and requires no extra
 * native toolchain dependency.
 *
 *   bun run check-toml-lint
 */

import {
  checkFileContents,
  checkRepositoryFiles,
  type FileCheckResult,
  REPO_ROOT,
  reportFileCheckResult,
} from "../lib/file-content-check.ts";
import { extensionOf } from "../../tools/quality-ratchet-files.ts";

/** True when `filePath` is a tracked TOML file that must parse cleanly. */
export function isTomlLintCandidate(filePath: string): boolean {
  if (filePath.startsWith("sandbox/")) return false;
  return extensionOf(filePath) === "toml";
}

/** Return an error message when `content` is not valid TOML, else undefined. */
export function validateTomlContent(content: string): string | undefined {
  const normalized = content.startsWith("\u{FEFF}")
    ? content.slice(1)
    : content;
  try {
    Bun.TOML.parse(normalized);
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

async function checkRepository(
  trackedFiles?: readonly string[],
  rootDir = REPO_ROOT,
): Promise<FileCheckResult> {
  return checkRepositoryFiles({
    name: "check-toml-lint",
    label: "TOML",
    isCandidate: isTomlLintCandidate,
    validate: validateTomlContent,
    trackedFiles,
    rootDir,
  });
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
  const result =
    cliFiles.length > 0
      ? await checkFileContents(cliFiles, validateTomlContent, rootDir)
      : await checkRepository(trackedFiles, rootDir);
  return reportFileCheckResult(
    "check-toml-lint",
    result,
    io === undefined ? undefined : { io },
  );
}

if (import.meta.main) {
  process.exit(await runCli(process.argv.slice(2)));
}
