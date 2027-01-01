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

import path from "node:path";
import { SyntaxValidator } from "fast-xml-validator";

import { trackedExistingFiles } from "../../lib/tracked-files.ts";
import { extensionOf } from "../../tools/quality-ratchet-files.ts";

const ROOT = path.resolve(import.meta.dir, "..", "..", "..");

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

export type XmlCheckResult = {
  readonly checked: number;
  readonly failures: readonly string[];
};

export async function checkXmlFiles(
  files: readonly string[],
  rootDir = ROOT,
): Promise<XmlCheckResult> {
  const failures: string[] = [];
  await Promise.all(
    files.map(async (file) => {
      const fullPath = path.isAbsolute(file) ? file : path.join(rootDir, file);
      const content = await Bun.file(fullPath).text();
      const problem = validateXmlContent(content);
      if (problem !== undefined) {
        failures.push(`${file}: ${problem}`);
      }
    }),
  );
  failures.sort();
  return { checked: files.length, failures };
}

export async function checkRepository(
  trackedFiles?: readonly string[],
  rootDir = ROOT,
): Promise<XmlCheckResult> {
  const tracked = trackedFiles ?? (await trackedExistingFiles());
  const files = tracked
    .filter((file) => isXmlWellformedCandidate(file))
    .toSorted();
  if (files.length === 0) {
    throw new Error(
      "check-xml-wellformed: no XML files found; the discovery rules are broken",
    );
  }
  return checkXmlFiles(files, rootDir);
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
