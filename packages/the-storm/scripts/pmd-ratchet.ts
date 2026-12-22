/**
 * Ratchet for PMD rules that existing Java code still breaks
 * (plugin/config/pmd/ratchet.xml). Every source set's pmdRatchet* task writes
 * an XML report; this script totals them as `rule -> file -> count` and
 * compares that with plugin/config/pmd/ratchet-baseline.json.
 *
 * A new (rule, file) pair or a higher count fails. A lower count, or a pair
 * that is gone, also fails until `--update` writes the tighter baseline, so
 * slack never stays behind for later code to grow into. `--update` refuses to
 * write while anything grew: the baseline may only fall.
 *
 * A count rises only through `--update --allow-increase`, which writes the
 * measured counts and prints every increase. The baseline diff is then the
 * approval surface. `--allow-increase` without `--update` is an error.
 *
 * A file PMD cannot analyse is recorded under the `ProcessingError` pseudo-rule,
 * so it can only leave the baseline, never join it.
 *
 * Run the Gradle `lint` task first (`bun run lint:jvm` does both).
 */

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

export const PROCESSING_ERROR = "ProcessingError";

/** rule -> file (relative to plugin/) -> count. */
export type RatchetCounts = Map<string, Map<string, number>>;

export type Change = {
  rule: string;
  file: string;
  baseline: number;
  current: number;
};

export type Comparison = { increases: Change[]; decreases: Change[] };

const BaselineSchema = z.record(
  z.string(),
  z.record(z.string(), z.number().int().positive()),
);

const XML_ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&apos;": "'",
};

function decodeXml(text: string): string {
  return text.replaceAll(
    /&(?:amp|lt|gt|quot|apos);/gu,
    (entity) => XML_ENTITIES[entity] ?? entity,
  );
}

function increment(counts: RatchetCounts, rule: string, file: string): void {
  const files = counts.get(rule) ?? new Map<string, number>();
  files.set(file, (files.get(file) ?? 0) + 1);
  counts.set(rule, files);
}

function attribute(tag: string, name: string): string {
  const match = new RegExp(`\\s${name}="([^"]*)"`, "u").exec(tag);
  if (match?.[1] === undefined) {
    throw new Error(`PMD report tag has no ${name} attribute: ${tag}`);
  }
  return decodeXml(match[1]);
}

const PLUGIN_DIR_MARKER = "/packages/the-storm/plugin/";
const CLIENT_DIR_MARKER = "/packages/the-storm/client/";
const WINDOWS_ABSOLUTE_PATH = /^[A-Za-z]:[/\\]/u;

function isAbsolutePath(filePath: string): boolean {
  return (
    path.isAbsolute(filePath) ||
    WINDOWS_ABSOLUTE_PATH.test(filePath) ||
    filePath.startsWith(String.raw`\\`)
  );
}

function isValidRelativePath(normalized: string): boolean {
  if (
    normalized === "" ||
    normalized === "." ||
    normalized === ".." ||
    isAbsolutePath(normalized) ||
    normalized.startsWith("/")
  ) {
    return false;
  }
  if (!normalized.startsWith("../")) {
    return true;
  }
  // `:dist:pmdRatchetE2e` compiles the shared wire codec from `../client/src/main/java/...`.
  return (
    normalized.startsWith("../client/") &&
    normalized.length > "../client/".length
  );
}

function stripWorktreeMarker(slashPath: string): string | undefined {
  const normalized = path.posix.normalize(slashPath);
  const pluginIndex = normalized.lastIndexOf(PLUGIN_DIR_MARKER);
  if (pluginIndex !== -1) {
    const candidate = path.posix.normalize(
      normalized.slice(pluginIndex + PLUGIN_DIR_MARKER.length),
    );
    if (
      candidate !== "" &&
      candidate !== "." &&
      candidate !== ".." &&
      !candidate.startsWith("../") &&
      !candidate.startsWith("/")
    ) {
      return candidate;
    }
  }
  const clientIndex = normalized.lastIndexOf(CLIENT_DIR_MARKER);
  if (clientIndex !== -1) {
    const rest = path.posix.normalize(
      normalized.slice(clientIndex + CLIENT_DIR_MARKER.length),
    );
    if (
      rest !== "" &&
      rest !== "." &&
      rest !== ".." &&
      !rest.startsWith("../") &&
      !rest.startsWith("/")
    ) {
      return `../client/${rest}`;
    }
  }
  return undefined;
}

function relativeToPluginDir(
  slashRaw: string,
  slashPluginDir: string,
): string | undefined {
  if (slashRaw.startsWith("/") && slashPluginDir.startsWith("/")) {
    return path.posix.relative(slashPluginDir, slashRaw);
  }
  if (
    WINDOWS_ABSOLUTE_PATH.test(slashRaw) &&
    WINDOWS_ABSOLUTE_PATH.test(slashPluginDir) &&
    slashRaw.slice(0, 2).toLowerCase() ===
      slashPluginDir.slice(0, 2).toLowerCase()
  ) {
    return path.posix.relative(slashPluginDir.slice(2), slashRaw.slice(2));
  }
  return undefined;
}

function normalizeReportPath(raw: string, pluginDir: string): string {
  const slashRaw = raw.replaceAll("\\", "/");
  if (!isAbsolutePath(raw)) {
    const normalized = path.posix.normalize(slashRaw);
    if (isValidRelativePath(normalized)) {
      return normalized;
    }
    throw new Error(
      `PMD report path escapes ${pluginDir}: ${raw} (normalized: ${normalized})`,
    );
  }

  const slashPluginDir = pluginDir.replaceAll("\\", "/");
  const relative = relativeToPluginDir(slashRaw, slashPluginDir);
  if (relative !== undefined && isValidRelativePath(relative)) {
    return relative;
  }

  const fromMarker = stripWorktreeMarker(slashRaw);
  if (fromMarker !== undefined && isValidRelativePath(fromMarker)) {
    return fromMarker;
  }

  throw new Error(`PMD report path is outside ${pluginDir}: ${raw}`);
}

/**
 * Add one PMD XML report's findings to `counts`. File paths become relative
 * to `pluginDir` (accepting already-relativized paths, local absolute paths,
 * and foreign-worktree paths restored from Gradle's build cache). A
 * configuration error means a rule did not run, so it throws rather than
 * letting the rule's count fall to zero.
 */
export function addReport(
  counts: RatchetCounts,
  xml: string,
  pluginDir: string,
): void {
  const configError = /<configerror\b[^>]*>/u.exec(xml);
  if (configError !== null) {
    throw new Error(`PMD configuration error: ${configError[0]}`);
  }
  for (const fileMatch of xml.matchAll(
    /<file\s+name="([^"]*)">([\s\S]*?)<\/file>/gu,
  )) {
    const file = normalizeReportPath(decodeXml(fileMatch[1] ?? ""), pluginDir);
    for (const violation of (fileMatch[2] ?? "").matchAll(
      /<violation\b[^>]*>/gu,
    )) {
      increment(counts, attribute(violation[0], "rule"), file);
    }
  }
  for (const error of xml.matchAll(/<error\b[^>]*>/gu)) {
    increment(
      counts,
      PROCESSING_ERROR,
      normalizeReportPath(attribute(error[0], "filename"), pluginDir),
    );
  }
}

export function parseBaseline(json: unknown): RatchetCounts {
  const parsed = BaselineSchema.parse(json);
  return new Map(
    Object.entries(parsed).map(([rule, files]) => [
      rule,
      new Map(Object.entries(files)),
    ]),
  );
}

function sorted(keys: Iterable<string>): string[] {
  return [...new Set(keys)].sort((left, right) => {
    if (left < right) {
      return -1;
    }
    return left > right ? 1 : 0;
  });
}

export function serializeBaseline(counts: RatchetCounts): string {
  const record: Record<string, Record<string, number>> = {};
  for (const rule of sorted(counts.keys())) {
    const files = counts.get(rule) ?? new Map<string, number>();
    if (files.size === 0) {
      continue;
    }
    record[rule] = Object.fromEntries(
      sorted(files.keys()).map((file) => [file, files.get(file) ?? 0]),
    );
  }
  return `${JSON.stringify(record, null, 2)}\n`;
}

export function compareCounts(
  baseline: RatchetCounts,
  current: RatchetCounts,
): Comparison {
  const increases: Change[] = [];
  const decreases: Change[] = [];
  for (const rule of sorted([...baseline.keys(), ...current.keys()])) {
    const before = baseline.get(rule) ?? new Map<string, number>();
    const after = current.get(rule) ?? new Map<string, number>();
    for (const file of sorted([...before.keys(), ...after.keys()])) {
      const change = {
        rule,
        file,
        baseline: before.get(file) ?? 0,
        current: after.get(file) ?? 0,
      };
      if (change.current > change.baseline) {
        increases.push(change);
      } else if (change.current < change.baseline) {
        decreases.push(change);
      }
    }
  }
  return { increases, decreases };
}

export function totals(counts: RatchetCounts): string {
  return sorted(counts.keys())
    .map((rule) => {
      const files = counts.get(rule) ?? new Map<string, number>();
      const total = [...files.values()].reduce((sum, n) => sum + n, 0);
      return `${rule} ${String(total)} in ${String(files.size)} files`;
    })
    .join(", ");
}

function describe(change: Change): string {
  return `  ${change.rule} ${change.file}: ${String(change.baseline)} -> ${String(change.current)}`;
}

export async function measure(pluginDir: string): Promise<RatchetCounts> {
  const reports = await Array.fromAsync(
    new Bun.Glob("**/build/reports/pmd-ratchet/*.xml").scan({
      cwd: pluginDir,
      absolute: true,
    }),
  );
  if (reports.length === 0) {
    throw new Error(
      `No pmdRatchet reports under ${pluginDir}; run the Gradle lint task first.`,
    );
  }
  const counts: RatchetCounts = new Map();
  for (const report of reports.sort()) {
    addReport(counts, await readFile(report, "utf8"), pluginDir);
  }
  return counts;
}

export type Options = { update: boolean; allowIncrease: boolean };

export function parseOptions(argv: readonly string[]): Options {
  const update = argv.includes("--update");
  const allowIncrease = argv.includes("--allow-increase");
  if (allowIncrease && !update) {
    throw new Error("--allow-increase only applies together with --update.");
  }
  return { update, allowIncrease };
}

export type Outcome = {
  exitCode: number;
  write: boolean;
  /** Printed to stderr, in order. */
  messages: string[];
};

/** Decide whether the measured counts pass, fail, or replace the baseline. */
export function decide(options: Options, comparison: Comparison): Outcome {
  const { increases, decreases } = comparison;
  if (increases.length > 0) {
    if (options.update && options.allowIncrease) {
      return {
        exitCode: 0,
        write: true,
        messages: [
          "PMD ratchet findings grew; --allow-increase writes them into the baseline for review:",
          ...increases.map((change) => describe(change)),
        ],
      };
    }
    return {
      exitCode: 1,
      write: false,
      messages: [
        "PMD ratchet findings grew. Fix them; the baseline may only fall:",
        ...increases.map((change) => describe(change)),
      ],
    };
  }
  if (decreases.length === 0) {
    return { exitCode: 0, write: false, messages: [] };
  }
  if (options.update) {
    return { exitCode: 0, write: true, messages: [] };
  }
  return {
    exitCode: 1,
    write: false,
    messages: [
      "PMD ratchet findings fell. Run `bun scripts/pmd-ratchet.ts --update` and commit the tighter baseline:",
      ...decreases.map((change) => describe(change)),
    ],
  };
}

async function main(argv: readonly string[]): Promise<number> {
  const options = parseOptions(argv);
  const pluginDir = path.resolve(import.meta.dir, "../plugin");
  const baselinePath = path.join(pluginDir, "config/pmd/ratchet-baseline.json");
  const baseline = parseBaseline(
    JSON.parse(await readFile(baselinePath, "utf8")),
  );
  const current = await measure(pluginDir);
  const comparison = compareCounts(baseline, current);

  process.stdout.write(`pmd-ratchet: ${totals(current)}\n`);
  const outcome = decide(options, comparison);
  for (const message of outcome.messages) console.error(message);
  if (outcome.write) {
    await writeFile(baselinePath, serializeBaseline(current));
    const changed = comparison.increases.length + comparison.decreases.length;
    process.stdout.write(
      `Rewrote ${String(changed)} entries in ${baselinePath}.\n`,
    );
  }
  return outcome.exitCode;
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2));
}
