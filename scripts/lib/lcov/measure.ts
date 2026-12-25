/** Finds, merges and measures the coverage reports of one workspace. */
import { stat } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  coverageArtifactFilename,
  readWorkspaceTests,
  sanitizeWorkspace,
  stepRunsInTier,
  type TestStep,
  testStepReportName,
  workspaceDirectories,
} from "../../ci/test-manifest-schema.ts";
import {
  addCoberturaReport,
  addGoProfile,
  addLcovReport,
  coveragePercent,
  type MergedCoverage,
  ownFiles,
  summarizeCoverage,
} from "./merge.ts";
import { METRICS } from "./baseline.ts";

type ReportStep = {
  readonly step: string;
  readonly file: string;
  /** False for a Go profile, which has no function records. */
  readonly functions: boolean;
};

/** The report files a workspace's `ci` tier steps write, one per step. */
export function coverageReportSteps(steps: readonly TestStep[]): ReportStep[] {
  return steps.flatMap((step, index) => {
    const file = coverageArtifactFilename(step);
    return file === undefined || !stepRunsInTier(step, "ci")
      ? []
      : [
          {
            step: testStepReportName(step, index),
            file,
            functions: step.runner !== "go",
          },
        ];
  });
}

/** Whether `file` exists and was written at or after `sinceMs`. */
async function writtenSince(file: string, sinceMs: number): Promise<boolean> {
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

async function readReport(
  report: string,
  workspaceRoot: string,
): Promise<MergedCoverage> {
  const coverage: MergedCoverage = new Map();
  const text = await Bun.file(report).text();
  switch (path.basename(report)) {
    case "lcov.info":
      addLcovReport(coverage, text, workspaceRoot);
      break;
    case "coverage.out":
      addGoProfile(
        coverage,
        text,
        await Bun.file(path.join(workspaceRoot, "go.mod")).text(),
      );
      break;
    case "coverage.cobertura.xml":
      addCoberturaReport(coverage, text, workspaceRoot);
      break;
    default:
      throw new Error(`No reader for coverage report ${report}`);
  }
  return coverage;
}

function mergeInto(target: MergedCoverage, source: MergedCoverage): void {
  for (const [file, coverage] of source) {
    const merged = target.get(file);
    if (merged === undefined) {
      target.set(file, coverage);
      continue;
    }
    for (const metric of METRICS) {
      for (const [key, hits] of coverage[metric]) {
        merged[metric].set(key, (merged[metric].get(key) ?? 0) + hits);
      }
    }
  }
}

type MeasuredCoverage = {
  readonly lines: number;
  /** Undefined when no report counts functions. */
  readonly functions: number | undefined;
};

/**
 * Merge `reports` and measure the workspace over its own files only, in
 * percent. A report without a single line, or reports without a line of the
 * workspace's own files, would read as 100% and are returned as `empty`.
 */
export async function measureReports(options: {
  readonly workspaceRoot: string;
  readonly nestedWorkspaces: readonly string[];
  readonly reports: readonly {
    readonly path: string;
    readonly functions: boolean;
  }[];
}): Promise<
  | { readonly status: "measured"; readonly measured: MeasuredCoverage }
  | { readonly status: "empty"; readonly reports: readonly string[] }
> {
  const merged: MergedCoverage = new Map();
  const empty: string[] = [];
  for (const report of options.reports) {
    const coverage = await readReport(report.path, options.workspaceRoot);
    if (summarizeCoverage(coverage).lines.total === 0) empty.push(report.path);
    mergeInto(merged, coverage);
  }
  const own = summarizeCoverage(ownFiles(merged, options.nestedWorkspaces));
  if (empty.length === 0 && own.lines.total > 0) {
    return {
      status: "measured",
      measured: {
        lines: coveragePercent(own.lines),
        functions: options.reports.some(({ functions }) => functions)
          ? coveragePercent(own.functions)
          : undefined,
      },
    };
  }
  return {
    status: "empty",
    reports:
      empty.length > 0
        ? empty
        : options.reports.map(({ path: report }) => report),
  };
}

/**
 * `unmeasured`: no step writes a report. `absent`: none of the reports was
 * written. `incomplete`: `reports` were not. `empty`: `reports` hold no line.
 */
export type Measurement =
  | { readonly status: "measured"; readonly measured: MeasuredCoverage }
  | { readonly status: "unmeasured" | "absent" }
  | {
      readonly status: "incomplete" | "empty";
      readonly reports: readonly string[];
    };

const PackageNameSchema = z.object({ name: z.string().min(1) }).loose();

/**
 * Measures packages by name from the reports a coverage run left behind,
 * counting only those written at or after `sinceMs`.
 */
export async function packageMeasurer(
  repositoryRoot: string,
  sinceMs: number,
): Promise<(packageName: string) => Promise<Measurement>> {
  const directories = await workspaceDirectories(repositoryRoot);
  const byPackage = new Map<string, string>();
  for (const directory of directories) {
    const manifest = Bun.file(
      path.join(repositoryRoot, directory, "package.json"),
    );
    if (!(await manifest.exists())) continue;
    byPackage.set(
      PackageNameSchema.parse(await manifest.json()).name,
      directory,
    );
  }
  const relative = (report: string) => path.relative(repositoryRoot, report);

  return async (packageName) => {
    const directory = byPackage.get(packageName);
    if (directory === undefined) {
      throw new Error(
        `${packageName} is not a workspace of this repository; run bun run check-coverage-baseline`,
      );
    }
    const tests = await readWorkspaceTests(repositoryRoot, directory);
    const reports = coverageReportSteps(tests?.steps ?? []).map(
      ({ step, file, functions }) => ({
        path: path.join(
          repositoryRoot,
          ".ci-reports/coverage/raw",
          sanitizeWorkspace(packageName),
          step,
          file,
        ),
        functions,
      }),
    );
    if (reports.length === 0) return { status: "unmeasured" };
    const missing: string[] = [];
    for (const report of reports) {
      if (!(await writtenSince(report.path, sinceMs))) {
        missing.push(relative(report.path));
      }
    }
    if (missing.length === reports.length) return { status: "absent" };
    if (missing.length > 0) return { status: "incomplete", reports: missing };
    const result = await measureReports({
      workspaceRoot: path.join(repositoryRoot, directory),
      nestedWorkspaces: directories
        .filter((other) => other.startsWith(`${directory}/`))
        .map((other) => other.slice(directory.length + 1)),
      reports,
    });
    return result.status === "empty"
      ? { status: "empty", reports: result.reports.map(relative) }
      : result;
  };
}
