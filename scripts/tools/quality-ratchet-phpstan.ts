/**
 * The `phpstan-baseline` entry of the quality ratchet: how many findings each
 * PHP file is allowed in a tracked `phpstan-baseline.neon`.
 *
 * PHPStan already fails when a baseline entry no longer matches, so a baseline
 * cannot keep a stale entry. Nothing in PHPStan stops someone from
 * regenerating it with more findings; pinning each file's total here does.
 */

import path from "node:path";
import { isInScope } from "./quality-ratchet-files.ts";

/** The baseline entry for PHPStan's findings; it is not a pattern rule. */
export const PHPSTAN_KEY = "phpstan-baseline";

export function isPhpstanBaseline(file: string): boolean {
  return (
    isInScope(file) && path.posix.basename(file) === "phpstan-baseline.neon"
  );
}

/** The one `key: value` line of a baseline entry, without NEON quotes. */
function soleValue(file: string, entry: string, key: string): string {
  const values = [
    ...entry.matchAll(new RegExp(String.raw`^\s*${key}: (.+)$`, "gmu")),
  ].map((match) => (match[1] ?? "").replaceAll(/^(['"])(.*)\1$/gu, "$2"));
  const [value] = values;
  if (value === undefined || values.length > 1) {
    throw new Error(
      `${file}: every entry needs exactly one "${key}"; regenerate it instead of editing it:\n${entry}`,
    );
  }
  return value;
}

/**
 * Findings per PHP file, by repository path. Only the shape PHPStan writes is
 * accepted: an entry without a count or a path would silence without limit.
 */
export function countPhpstanBaseline(
  file: string,
  text: string,
): Map<string, number> {
  const counts = new Map<string, number>();
  const [header = "", ...entries] = text.split(/^\t\t-$/mu);
  if (!/^parameters:\n\tignoreErrors:(?: \[\])?\s*$/u.test(header)) {
    throw new Error(
      `${file}: not a baseline PHPStan wrote (unexpected content before the first entry)`,
    );
  }
  for (const entry of entries) {
    const count = soleValue(file, entry, "count");
    const relative = soleValue(file, entry, "path");
    if (!/^[1-9]\d*$/u.test(count)) {
      throw new Error(`${file}: "${count}" is not a count of findings`);
    }
    if (path.posix.isAbsolute(relative) || /[*?]/u.test(relative)) {
      throw new Error(`${file}: "${relative}" is not a relative file path`);
    }
    const key = path.posix.join(path.posix.dirname(file), relative);
    counts.set(key, (counts.get(key) ?? 0) + Number(count));
  }
  return counts;
}

/** Findings per PHP file over every tracked PHPStan baseline. */
export async function countPhpstanFindings(
  paths: readonly string[],
  read: (file: string) => Promise<string>,
): Promise<Map<string, number>> {
  const findings = new Map<string, number>();
  for (const file of paths.filter((candidate) =>
    isPhpstanBaseline(candidate),
  )) {
    const text = await read(file);
    if (text === "") continue;
    for (const [key, count] of countPhpstanBaseline(file, text)) {
      findings.set(key, (findings.get(key) ?? 0) + count);
    }
  }
  return findings;
}
