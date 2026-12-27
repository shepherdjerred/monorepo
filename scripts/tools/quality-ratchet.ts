#!/usr/bin/env bun

/**
 * Quality ratchet — counts every way of silencing a check, per file, so the
 * counts are not fungible.
 *
 * Each count is pinned to a specific file. You cannot add a suppression in one
 * file by removing one from another. A match in a file the baseline does not
 * list, or more matches than it allows, fails; so does a file with fewer than
 * it allows, until the baseline is tightened. The rules, the languages they
 * read and the file universe (`git ls-files`) are in `quality-ratchet-rules.ts`
 * and `quality-ratchet-files.ts`.
 *
 * The `file-length` entry works the same way for length: a tracked source file
 * over 500 physical lines, in any language but TypeScript, is pinned at its
 * line count. So does the `phpstan-baseline` entry for the findings each PHP
 * file has in PHPStan's own baseline (`quality-ratchet-phpstan.ts`).
 */

import { z } from "zod";
import { run } from "../lib/run.ts";
import {
  EXCLUDED_PATH_PREFIXES,
  FILE_LENGTH_LIMIT,
  isInScope,
  isLengthChecked,
  isTestPath,
  languageOfPath,
  languageOfShebang,
  physicalLines,
  type Language,
} from "./quality-ratchet-files.ts";
import {
  PHPSTAN_KEY,
  countPhpstanFindings,
  isPhpstanBaseline,
} from "./quality-ratchet-phpstan.ts";
import {
  READ_LANGUAGES,
  RULES,
  type Matcher,
  type Rule,
} from "./quality-ratchet-rules.ts";

export const BASELINE_FILE = ".quality-baseline.json";
/** The baseline entry for the file-length rule; it is not a pattern rule. */
export const FILE_LENGTH_KEY = "file-length";

const countMap = z.record(z.string(), z.number().int().positive());
const BaselineSchema = z.record(z.string(), countMap);
export type Baseline = z.infer<typeof BaselineSchema>;
/** The baseline key `scripts/checks/config-suppressions` owns and checks. */
const FOREIGN_KEY = "config-suppressions";

function parseRaw(text: string): Record<string, unknown> {
  return z.record(z.string(), z.unknown()).parse(JSON.parse(text));
}

function ownKeys(text: string): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(parseRaw(text)).filter(([key]) => key !== FOREIGN_KEY),
  );
}
/** rule key -> file -> matching lines */
export type Counts = Map<string, Map<string, number>>;

export function parseBaseline(text: string, rules = RULES): Baseline {
  const baseline = BaselineSchema.parse(ownKeys(text));
  const expected = [
    ...rules.map((rule) => rule.key),
    FILE_LENGTH_KEY,
    PHPSTAN_KEY,
  ].sort();
  const actual = Object.keys(baseline).sort();
  if (expected.join("\n") !== actual.join("\n")) {
    throw new Error(
      `${BASELINE_FILE} must hold exactly one entry per rule.\n  rules:    ${expected.join(", ")}\n  baseline: ${actual.join(", ")}`,
    );
  }
  return baseline;
}

/** The language a rule reads the file as, or undefined when no rule reads it. */
export function languageOf(path: string, text: string): Language | undefined {
  const byName = languageOfPath(path);
  if (byName !== "unknown") return byName;
  const newline = text.indexOf("\n");
  return languageOfShebang(newline === -1 ? text : text.slice(0, newline));
}

/** Count each rule's matching lines (or whole-file matches) in one file. */
export function countFile(
  path: string,
  text: string,
  rules: readonly Rule[] = RULES,
): Map<string, number> {
  const counts = new Map<string, number>();
  const language = languageOf(path, text);
  if (language === undefined) return counts;
  const test = isTestPath(path);
  let lines: string[] | undefined;
  for (const rule of rules) {
    const matchers = rule.matchers.filter(
      (m) =>
        m.languages.includes(language) &&
        (m.testsOnly !== true || test) &&
        m.excludePath?.test(path) !== true,
    );
    if (matchers.length === 0) continue;
    let count = 0;
    const lineMatchers: Matcher[] = [];
    for (const matcher of matchers) {
      if (matcher.count === undefined) {
        lineMatchers.push(matcher);
      } else if (matcher.pattern.test(text)) {
        count += matcher.count(text, test);
      }
    }
    if (lineMatchers.some((m) => m.pattern.test(text))) {
      lines ??= text.split("\n");
      count += lines.filter((line) =>
        lineMatchers.some((m) => m.pattern.test(line)),
      ).length;
    }
    if (count > 0) counts.set(rule.key, count);
  }
  return counts;
}

/** Whether a file is worth opening: in scope and possibly read by a rule. */
export function isCandidate(path: string): boolean {
  if (!isInScope(path)) return false;
  const language = languageOfPath(path);
  return (
    language === "unknown" ||
    (language !== undefined && READ_LANGUAGES.has(language))
  );
}

const READ_BATCH = 256;

/** Tracked files over the length limit, with their physical line counts. */
export async function countLongFiles(
  paths: readonly string[],
  readBytes: (path: string) => Promise<Uint8Array>,
): Promise<Map<string, number>> {
  const long = new Map<string, number>();
  const candidates = paths.filter((path) => isLengthChecked(path));
  for (let start = 0; start < candidates.length; start += READ_BATCH) {
    const batch = candidates.slice(start, start + READ_BATCH);
    const all = await Promise.all(batch.map(async (path) => readBytes(path)));
    for (const [index, path] of batch.entries()) {
      const lines = physicalLines(all[index] ?? new Uint8Array());
      if (lines > FILE_LENGTH_LIMIT) long.set(path, lines);
    }
  }
  return long;
}

export async function countFiles(
  paths: readonly string[],
  read: (path: string) => Promise<string>,
  rules: readonly Rule[] = RULES,
): Promise<Counts> {
  const counts: Counts = new Map(rules.map((rule) => [rule.key, new Map()]));
  const candidates = paths.filter((path) => isCandidate(path));
  // Read in batches: opening every tracked file at once exhausts descriptors.
  for (let start = 0; start < candidates.length; start += READ_BATCH) {
    const batch = candidates.slice(start, start + READ_BATCH);
    const texts = await Promise.all(batch.map(async (path) => read(path)));
    for (const [index, path] of batch.entries()) {
      const text = texts[index] ?? "";
      if (text.includes("\0")) continue;
      for (const [key, count] of countFile(path, text, rules)) {
        counts.get(key)?.set(path, count);
      }
    }
  }
  return counts;
}

/**
 * Tracked regular files, as `git ls-files --stage` lists them. Symlinks and
 * submodules are skipped: their targets are counted where they live.
 */
export function parseStagedListing(listing: string): string[] {
  return listing
    .split("\0")
    .filter((entry) => /^100(?:644|755) /u.test(entry))
    .map((entry) => entry.slice(entry.indexOf("\t") + 1));
}

export async function trackedFiles(): Promise<string[]> {
  const result = await run(["git", "ls-files", "--stage", "-z"], {
    capture: true,
    secret: true,
  });
  return parseStagedListing(result.stdout);
}

/** A tracked file's text, or "" when the working tree has deleted it. */
async function readTracked(path: string): Promise<string> {
  const file = Bun.file(path);
  return (await file.exists()) ? file.text() : "";
}

/** A tracked file's bytes, or none when the working tree has deleted it. */
async function readTrackedBytes(path: string): Promise<Uint8Array> {
  const file = Bun.file(path);
  return (await file.exists()) ? file.bytes() : new Uint8Array();
}

/** Baseline exclusions that match no tracked path; a stale one must be removed. */
export function staleExclusions(trackedPaths: readonly string[]): string[] {
  return EXCLUDED_PATH_PREFIXES.filter(
    (prefix) => !trackedPaths.some((path) => path.startsWith(prefix)),
  );
}

export const SUPPRESSION_FILE_NAMES = new Set([
  "oxlint-suppressions.json",
  "eslint-suppressions.json",
]);

/** File-based lint suppression baselines, which are banned outright. */
export function suppressionFiles(paths: readonly string[]): string[] {
  return paths
    .filter((path) => isInScope(path))
    .filter((path) => SUPPRESSION_FILE_NAMES.has(path.split("/").at(-1) ?? ""))
    .sort();
}

/** What a count measures, where it is not matching lines (read by `judgeRule`). */
const COUNT_UNITS: Readonly<Record<string, string>> = {
  [FILE_LENGTH_KEY]: "lines",
  [PHPSTAN_KEY]: "findings",
};

function shrunkFailure(
  key: string,
  file: string,
  actual: number,
  allowed: number,
): string | undefined {
  if (actual >= allowed) return undefined;
  const unit = COUNT_UNITS[key];
  if (key === FILE_LENGTH_KEY && actual === 0) {
    return `${file} no longer exceeds the limit but is allowed ${String(allowed)} lines — remove the entry`;
  }
  return `${file} has ${String(actual)} ${unit ?? `${key} matches`} but ${String(allowed)} allowed — tighten to ${String(actual)}${actual === 0 ? " (remove the entry)" : ""}`;
}

/**
 * Compare one rule's counts with its allowance. With `only`, judge just
 * those files (a staged change); otherwise judge every file both ways.
 */
export function judgeRule(
  key: string,
  current: ReadonlyMap<string, number>,
  allowed: Readonly<Record<string, number>>,
  only?: ReadonlySet<string>,
): string[] {
  const judged = (file: string) => only === undefined || only.has(file);
  const failures: string[] = [];
  for (const [file, count] of current) {
    if (!judged(file)) continue;
    const allowedForFile = allowed[file];
    if (allowedForFile === undefined) {
      failures.push(
        `${key} found in unallowed file: ${file} (${String(count)} ${COUNT_UNITS[key] ?? "occurrences"})`,
      );
    } else if (count > allowedForFile) {
      failures.push(
        `${key} count increased in ${file} (${String(count)} > ${String(allowedForFile)} allowed)`,
      );
    }
  }
  for (const [file, allowedCount] of Object.entries(allowed)) {
    if (!judged(file)) continue;
    const failure = shrunkFailure(
      key,
      file,
      current.get(file) ?? 0,
      allowedCount,
    );
    if (failure !== undefined) failures.push(failure);
  }
  return failures;
}

function sum(values: Iterable<number>): number {
  return [...values].reduce((a, b) => a + b, 0);
}

export type Verdict = { failures: string[]; summary: string[] };

/** Count the tracked tree and judge it against the committed baseline. */
export async function judgeTree(only?: ReadonlySet<string>): Promise<Verdict> {
  const baseline = parseBaseline(await Bun.file(BASELINE_FILE).text());
  const tracked = await trackedFiles();
  const failures = [
    ...staleExclusions(tracked).map(
      (prefix) => `exclusion matches no tracked file; remove it: ${prefix}`,
    ),
    ...suppressionFiles(tracked).map(
      (file) => `file-based lint suppression baseline is banned: ${file}`,
    ),
  ];
  const paths =
    only === undefined ? tracked : tracked.filter((p) => only.has(p));
  const counts = await countFiles(paths, readTracked);
  const long = await countLongFiles(paths, readTrackedBytes);
  const summary: string[] = [];
  for (const rule of RULES) {
    const current = counts.get(rule.key) ?? new Map<string, number>();
    const allowed = baseline[rule.key] ?? {};
    summary.push(
      `  ${rule.key}: ${String(sum(current.values()))} / ${String(sum(Object.values(allowed)))} allowed`,
    );
    failures.push(...judgeRule(rule.key, current, allowed, only));
  }
  const allowedLong = baseline[FILE_LENGTH_KEY] ?? {};
  summary.push(
    `  ${FILE_LENGTH_KEY}: ${String(long.size)} / ${String(Object.keys(allowedLong).length)} files over ${String(FILE_LENGTH_LIMIT)} lines allowed`,
  );
  failures.push(...judgeRule(FILE_LENGTH_KEY, long, allowedLong, only));
  // PHPStan's baseline is one file for a whole package, so a staged change to
  // it is judged for every PHP file it names.
  if (only === undefined || [...only].some((p) => isPhpstanBaseline(p))) {
    const findings = await countPhpstanFindings(tracked, readTracked);
    const allowed = baseline[PHPSTAN_KEY] ?? {};
    summary.push(
      `  ${PHPSTAN_KEY}: ${String(sum(findings.values()))} / ${String(sum(Object.values(allowed)))} allowed`,
    );
    failures.push(...judgeRule(PHPSTAN_KEY, findings, allowed));
  }
  return { failures, summary };
}

/**
 * An allowance lowered to today's counts: a file that shrank gets its new
 * count, a file with none left (or at the length limit) loses its entry. A
 * file that grew keeps its old value (and still fails), and none is ever added.
 */
export function tightenCounts(
  allowed: Readonly<Record<string, number>>,
  current: ReadonlyMap<string, number>,
): Record<string, number> {
  const tightened: Record<string, number> = {};
  for (const [file, limit] of Object.entries(allowed)) {
    const actual = current.get(file);
    if (actual !== undefined) tightened[file] = Math.min(actual, limit);
  }
  return tightened;
}

async function tighten(
  key: string,
  current: ReadonlyMap<string, number>,
): Promise<void> {
  const text = await Bun.file(BASELINE_FILE).text();
  const before = parseBaseline(text)[key] ?? {};
  const after = tightenCounts(before, current);
  await Bun.write(
    BASELINE_FILE,
    `${JSON.stringify({ ...parseRaw(text), [key]: after }, null, 2)}\n`,
  );
  console.log(
    `${key}: ${String(Object.keys(before).length)} entries tightened to ${String(Object.keys(after).length)}`,
  );
}

async function main() {
  if (process.argv.includes("--tighten-file-length")) {
    await tighten(
      FILE_LENGTH_KEY,
      await countLongFiles(await trackedFiles(), readTrackedBytes),
    );
    return;
  }
  if (process.argv.includes("--tighten-phpstan-baseline")) {
    await tighten(
      PHPSTAN_KEY,
      await countPhpstanFindings(await trackedFiles(), readTracked),
    );
    return;
  }
  const { failures, summary } = await judgeTree();
  console.log("Suppression counts (current / allowed):");
  for (const line of summary) console.log(line);
  for (const failure of failures) console.error(`FAIL: ${failure}`);
  if (failures.length > 0) {
    console.error(
      `\nQuality ratchet failed. Fix the cause; a deliberate exception is a reviewed\nper-file entry in ${BASELINE_FILE}.\nA file-length entry that is too high is lowered by --tighten-file-length,\na ${PHPSTAN_KEY} entry by --tighten-phpstan-baseline.`,
    );
    process.exit(1);
  }
  console.log("\nQuality ratchet passed");
}

if (import.meta.main) {
  await main();
}
