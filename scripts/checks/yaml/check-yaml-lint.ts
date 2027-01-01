#!/usr/bin/env bun
/**
 * Validates YAML syntax, duplicate mapping keys, and hygiene across every
 * tracked `.yaml` and `.yml` file outside `sandbox/`.
 *
 * Uses `yaml` (already in `@shepherdjerred/root-scripts`) so the check is pure
 * TypeScript, deterministic, and identical across macOS and Linux CI with no
 * extra native toolchain dependency.
 *
 *   bun run check-yaml-lint
 */

import { parseAllDocuments } from "yaml";

import {
  checkFileContents,
  checkRepositoryFiles,
  type FileCheckResult,
  REPO_ROOT,
} from "../lib/file-content-check.ts";
import { extensionOf } from "../../tools/quality-ratchet-files.ts";

export const YAML_EXTENSIONS: ReadonlySet<string> = new Set(["yaml", "yml"]);

/** True when `filePath` is a tracked YAML file that must pass YAML lint. */
export function isYamlLintCandidate(filePath: string): boolean {
  if (filePath.startsWith("sandbox/")) return false;
  const extension = extensionOf(filePath);
  return extension !== undefined && YAML_EXTENSIONS.has(extension);
}

/** Return an error message when `content` fails YAML syntax or hygiene checks, else undefined. */
export function validateYamlContent(content: string): string | undefined {
  const normalized = content.startsWith("\u{FEFF}")
    ? content.slice(1)
    : content;

  if (normalized.includes("\r\n")) {
    return "CRLF line endings are not allowed";
  }

  if (normalized.length > 0 && !normalized.endsWith("\n")) {
    return "missing final newline";
  }

  const lines = normalized.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const lineNumber = (index + 1).toString();
    if (line.includes("\t")) {
      return `line ${lineNumber}: forbidden tab character`;
    }
    if (/[ \t]+$/u.test(line)) {
      return `line ${lineNumber}: trailing whitespace`;
    }
  }

  try {
    const documents = parseAllDocuments(normalized, {
      strict: true,
      uniqueKeys: true,
    });
    for (const document of documents) {
      const firstError = document.errors[0];
      if (firstError !== undefined) {
        return firstError.message.split("\n")[0] ?? firstError.message;
      }
    }
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

export async function checkYamlFiles(
  files: readonly string[],
  rootDir = REPO_ROOT,
): Promise<FileCheckResult> {
  return checkFileContents(files, validateYamlContent, rootDir);
}

export async function checkRepository(
  trackedFiles?: readonly string[],
  rootDir = REPO_ROOT,
): Promise<FileCheckResult> {
  return checkRepositoryFiles({
    name: "check-yaml-lint",
    label: "YAML",
    isCandidate: isYamlLintCandidate,
    validate: validateYamlContent,
    trackedFiles,
    rootDir,
  });
}

if (import.meta.main) {
  const cliFiles = process.argv.slice(2);
  const { checked, failures } =
    cliFiles.length > 0
      ? await checkYamlFiles(cliFiles)
      : await checkRepository();
  if (failures.length > 0) {
    for (const failure of failures) {
      console.error(`FAIL ${failure}`);
    }
    console.error(
      `\ncheck-yaml-lint: FAIL (${failures.length.toString()} of ${checked.toString()} files)`,
    );
    process.exit(1);
  }
  console.log(`check-yaml-lint: OK (${checked.toString()} files)`);
}
