/**
 * Merges the per-step LCOV reports of one workspace into one figure. Each
 * `ci` tier step (a shard or group) runs in its own Vitest process and sees
 * only part of the suite, so a workspace's coverage is the union of its steps.
 */
import { stat } from "node:fs/promises";
import path from "node:path";
import {
  coverageArtifactFilename,
  sanitizeWorkspace,
  testStepReportName,
} from "../../ci/ci-reporting.ts";
import {
  readWorkspaceTests,
  stepRunsInTier,
} from "../../ci/test-manifest-schema.ts";

type FileCoverage = {
  readonly lines: Map<number, number>;
  readonly functions: Map<string, number>;
};

/** Source file (relative to the workspace root, `/`-separated) to hits. */
export type MergedCoverage = Map<string, FileCoverage>;

export type CoverageMetric = {
  readonly covered: number;
  readonly total: number;
};

export type CoverageTotals = {
  readonly lines: CoverageMetric;
  readonly functions: CoverageMetric;
};

function fileCoverage(merged: MergedCoverage, file: string): FileCoverage {
  const existing = merged.get(file);
  if (existing !== undefined) return existing;
  const created: FileCoverage = { lines: new Map(), functions: new Map() };
  merged.set(file, created);
  return created;
}

function sourcePath(value: string, workspaceRoot: string): string {
  const relative = path.isAbsolute(value)
    ? path.relative(workspaceRoot, value)
    : value;
  return relative.split(path.sep).join("/");
}

function parseCount(value: string, record: string): number {
  const count = Number(value);
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new Error(`Malformed LCOV record: ${record}`);
  }
  return count;
}

function functionKey(name: string, seen: Map<string, number>): string {
  const occurrence = seen.get(name) ?? 0;
  seen.set(name, occurrence + 1);
  return `${name}#${String(occurrence)}`;
}

/**
 * Adds one LCOV report to `merged`, summing hits per line and per function.
 * Functions are keyed by name and occurrence order, because `FNDA` records
 * name a function only by its `FN` name and a file may declare two functions
 * with the same name.
 */
export function addLcovReport(
  merged: MergedCoverage,
  report: string,
  workspaceRoot: string,
): void {
  let current: FileCoverage | undefined;
  let declared = new Map<string, number>();
  let executed = new Map<string, number>();
  for (const rawLine of report.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (line.startsWith("SF:")) {
      current = fileCoverage(merged, sourcePath(line.slice(3), workspaceRoot));
      declared = new Map();
      executed = new Map();
    } else if (line === "end_of_record") {
      current = undefined;
    } else if (current === undefined) {
      continue;
    } else if (line.startsWith("DA:")) {
      const [lineNumber, hits] = line.slice(3).split(",");
      if (lineNumber === undefined || hits === undefined) {
        throw new Error(`Malformed LCOV record: ${line}`);
      }
      const key = parseCount(lineNumber, line);
      current.lines.set(
        key,
        (current.lines.get(key) ?? 0) + parseCount(hits, line),
      );
    } else if (line.startsWith("FN:")) {
      const key = functionKey(line.slice(line.indexOf(",") + 1), declared);
      current.functions.set(key, current.functions.get(key) ?? 0);
    } else if (line.startsWith("FNDA:")) {
      const separator = line.indexOf(",");
      const hits = parseCount(line.slice(5, separator), line);
      const key = functionKey(line.slice(separator + 1), executed);
      current.functions.set(key, (current.functions.get(key) ?? 0) + hits);
    }
  }
}

/**
 * Keeps only the workspace's own files: drops files outside its directory
 * and files of nested workspaces, which their own workspace measures.
 */
export function ownFiles(
  merged: MergedCoverage,
  nestedWorkspaces: readonly string[],
): MergedCoverage {
  const owned: MergedCoverage = new Map();
  for (const [file, coverage] of merged) {
    const foreign =
      file.startsWith("../") ||
      path.isAbsolute(file) ||
      nestedWorkspaces.some((nested) => file.startsWith(`${nested}/`));
    if (!foreign) owned.set(file, coverage);
  }
  return owned;
}

export function summarizeCoverage(merged: MergedCoverage): CoverageTotals {
  let linesCovered = 0;
  let linesTotal = 0;
  let functionsCovered = 0;
  let functionsTotal = 0;
  for (const file of merged.values()) {
    for (const hits of file.lines.values()) {
      linesTotal += 1;
      if (hits > 0) linesCovered += 1;
    }
    for (const hits of file.functions.values()) {
      functionsTotal += 1;
      if (hits > 0) functionsCovered += 1;
    }
  }
  return {
    lines: { covered: linesCovered, total: linesTotal },
    functions: { covered: functionsCovered, total: functionsTotal },
  };
}

/** Istanbul's percentage: 100 when nothing is measurable. */
export function coveragePercent(metric: CoverageMetric): number {
  return metric.total === 0 ? 100 : (metric.covered / metric.total) * 100;
}

/** The `lcov.info` path every `ci` tier Vitest step of a workspace writes. */
export async function requiredCoverageReports(
  repositoryRoot: string,
  directory: string,
): Promise<string[]> {
  const tests = await readWorkspaceTests(repositoryRoot, directory);
  if (tests === undefined) {
    throw new Error(
      `${directory} has a coverage baseline but no ci-tests.json`,
    );
  }
  const reportDirectory = path.join(
    repositoryRoot,
    ".ci-reports/coverage/raw",
    sanitizeWorkspace(tests.package),
  );
  const reports = tests.steps.flatMap((step, index) =>
    stepRunsInTier(step, "ci") && coverageArtifactFilename(step) === "lcov.info"
      ? [
          path.join(
            reportDirectory,
            testStepReportName(step, index),
            "lcov.info",
          ),
        ]
      : [],
  );
  if (reports.length === 0) {
    throw new Error(
      `${tests.package} has a coverage baseline but no ci tier Vitest steps`,
    );
  }
  return reports;
}

/** Whether `file` exists and was written at or after `sinceMs`. */
export async function writtenSince(
  file: string,
  sinceMs: number,
): Promise<boolean> {
  try {
    const stats = await stat(file);
    return stats.mtimeMs >= sinceMs;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return false;
    }
    throw error;
  }
}

/** Merge `reports` and measure the workspace over its own files only. */
export async function measureWorkspaceCoverage(options: {
  readonly workspaceRoot: string;
  readonly nestedWorkspaces: readonly string[];
  readonly reports: readonly string[];
}): Promise<CoverageTotals> {
  const merged: MergedCoverage = new Map();
  for (const report of options.reports) {
    addLcovReport(merged, await Bun.file(report).text(), options.workspaceRoot);
  }
  return summarizeCoverage(ownFiles(merged, options.nestedWorkspaces));
}
