import { z } from "zod";

const RunDetailStatusParamSchema = z.enum([
  "all",
  "failed",
  "flaky",
  "passed",
  "skipped",
]);
type RunDetailStatusParam = z.infer<typeof RunDetailStatusParamSchema>;

type ReproTestCase = {
  readonly workspace: string;
  readonly runner: string;
  readonly filePath: string | null;
  readonly suiteName: string;
  readonly caseName: string;
};

/** Quotes a string for POSIX shells using single quotes. */
function shellQuote(value: string): string {
  return `'${value.replaceAll("'", String.raw`'\''`)}'`;
}

/**
 * Resolves the effective status filter tab value (`""` for all) for a run
 * detail view. Defaults to `"failed"` when failures exist and no explicit
 * `?status=` parameter is set in the URL.
 */
function resolveRunDetailStatusFilter(
  searchStatus: RunDetailStatusParam | undefined,
  failedCases: number,
): string {
  if (searchStatus === "all") return "";
  if (searchStatus !== undefined) return searchStatus;
  return failedCases > 0 ? "failed" : "";
}

/**
 * Computes the URL `?status=` search parameter for a user-selected status tab
 * value. Persists `"all"` when failures exist so the default `"failed"` filter
 * does not immediately override an explicit "All" choice.
 */
function nextRunDetailStatusSearch(
  next: string,
  failedCases: number,
): RunDetailStatusParam | undefined {
  if (next === "") {
    return failedCases > 0 ? "all" : undefined;
  }
  const parsed = RunDetailStatusParamSchema.safeParse(next);
  return parsed.success ? parsed.data : undefined;
}

/**
 * Builds a copyable local reproduction command for a single test case based on
 * its recorded runner, file path, and test name. Returns `null` for runners
 * whose generic report format (such as `"junit"`) does not map to a single
 * local CLI invocation.
 */
function buildReproCommand(row: ReproTestCase): string | null {
  const quotedName = shellQuote(row.caseName);
  const fileArg =
    row.filePath === null || row.filePath.length === 0
      ? ""
      : `${shellQuote(row.filePath)} `;

  switch (row.runner) {
    case "vitest":
      return `bun --no-install --bun vitest run ${fileArg}-t ${quotedName}`;
    case "vitest-browser":
      return `bun --no-install --bun vitest --config vitest.browser.config.ts run ${fileArg}-t ${quotedName}`;
    case "playwright":
      return `bun --no-install --bun playwright test ${fileArg}-g ${quotedName}`;
    case "go":
      return `go test ./... -run ${quotedName}`;
    case "cargo":
      return `cargo test ${quotedName}`;
    case "pytest":
      return `pytest ${fileArg}-k ${quotedName}`;
    case "dotnet":
      return `dotnet test --filter ${quotedName}`;
    case "swift":
      return `swift test --filter ${quotedName}`;
    case "junit":
      return null;
    default:
      return `bun test ${fileArg}-t ${quotedName}`;
  }
}

export const runDetailHelpers = {
  statusParamSchema: RunDetailStatusParamSchema,
  resolveStatusFilter: resolveRunDetailStatusFilter,
  nextStatusSearch: nextRunDetailStatusSearch,
  buildReproCommand,
};
