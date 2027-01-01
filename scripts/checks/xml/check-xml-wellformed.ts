#!/usr/bin/env bun
/**
 * Validates XML well-formedness across every tracked XML-family file outside
 * `sandbox/`: `.xml`, `.plist`, `.entitlements`, `.mobileconfig`,
 * `.xcprivacy`, `.xsl`, `.csproj`, `.props`, `.targets`, `.slnx`, `.xaml`,
 * `.nuspec`, `.resx`, and `.svg`.
 *
 * Uses `fast-xml-validator` (already in `@shepherdjerred/root-scripts`) so the
 * check is pure TypeScript, deterministic, and identical across macOS and Linux
 * CI with no extra native toolchain dependency.
 *
 *   bun run check-xml-wellformed
 */

import { SyntaxValidator } from "fast-xml-validator";

import {
  checkFileContents,
  checkRepositoryFiles,
  type FileCheckResult,
  REPO_ROOT,
} from "../lib/file-content-check.ts";
import { extensionOf } from "../../tools/quality-ratchet-files.ts";

export const XML_EXTENSIONS: ReadonlySet<string> = new Set([
  "csproj",
  "entitlements",
  "mobileconfig",
  "nuspec",
  "plist",
  "props",
  "resx",
  "slnx",
  "svg",
  "targets",
  "xaml",
  "xcprivacy",
  "xml",
  "xsl",
]);

/** True when `filePath` is a tracked XML-family file that must be well-formed. */
export function isXmlWellformedCandidate(filePath: string): boolean {
  if (filePath.startsWith("sandbox/")) return false;
  const extension = extensionOf(filePath);
  return extension !== undefined && XML_EXTENSIONS.has(extension);
}

/** Return an error message when `content` is not well-formed XML, else undefined. */
export function validateXmlContent(content: string): string | undefined {
  const normalized = content.startsWith("\u{FEFF}")
    ? content.slice(1)
    : content;
  try {
    SyntaxValidator.validate(normalized);
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

export async function checkXmlFiles(
  files: readonly string[],
  rootDir = REPO_ROOT,
): Promise<FileCheckResult> {
  return checkFileContents(files, validateXmlContent, rootDir);
}

export async function checkRepository(
  trackedFiles?: readonly string[],
  rootDir = REPO_ROOT,
): Promise<FileCheckResult> {
  return checkRepositoryFiles({
    name: "check-xml-wellformed",
    label: "XML",
    isCandidate: isXmlWellformedCandidate,
    validate: validateXmlContent,
    trackedFiles,
    rootDir,
  });
}

if (import.meta.main) {
  const { checked, failures } = await checkRepository();
  if (failures.length > 0) {
    for (const failure of failures) {
      console.error(`FAIL ${failure}`);
    }
    console.error(
      `\ncheck-xml-wellformed: FAIL (${failures.length.toString()} of ${checked.toString()} files)`,
    );
    process.exit(1);
  }
  console.log(`check-xml-wellformed: OK (${checked.toString()} files)`);
}
