import {
  IngestTestCaseSchema,
  type ExecutionStatus,
  type IngestTestCase,
  type RunnerKind,
} from "../../../../packages/test-engine/src/shared/ingest-schema.ts";

/** One `<testcase>` element, before results of the same test are merged. */
export type RawAttempt = {
  readonly workspace: string;
  readonly suiteName: string;
  readonly caseName: string;
  /** The Playwright project; one machine name for every other runner. */
  readonly project: string;
  readonly filePath?: string;
  readonly runner: RunnerKind;
  readonly status: ExecutionStatus;
  readonly durationMs: number;
  readonly retries: number;
  readonly failureKind?: string;
  readonly failureMessage?: string;
};

type Outcome = Pick<RawAttempt, "status" | "retries">;

/** Results of one test in one project: a pass after a failure is flaky. */
function resolveProject(group: readonly RawAttempt[]): Outcome {
  const hasFailed = group.some((item) => item.status === "failed");
  const hasPassed = group.some((item) => item.status === "passed");
  const hasFlaky = group.some((item) => item.status === "flaky");
  const reportedRetries = Math.max(...group.map((item) => item.retries));
  // Without a failure nothing was retried: separate tests share the name.
  const retries = hasFailed
    ? Math.max(group.length - 1, reportedRetries)
    : reportedRetries;
  if (hasFlaky || (hasFailed && hasPassed)) return { status: "flaky", retries };
  if (hasFailed) return { status: "failed", retries };
  const allSkipped = group.every((item) => item.status === "skipped");
  return { status: allSkipped ? "skipped" : "passed", retries };
}

/**
 * Projects run the same test separately, so a pass in one does not excuse a
 * failure in another.
 */
function resolveGroup(group: readonly RawAttempt[]): Outcome {
  const projects = Map.groupBy(group, (item) => item.project)
    .values()
    .map((project) => resolveProject(project))
    .toArray();
  const statuses = new Set(projects.map((item) => item.status));
  const status =
    (["failed", "flaky", "passed"] as const).find((item) =>
      statuses.has(item),
    ) ?? "skipped";
  return {
    status,
    retries: projects.reduce((sum, item) => sum + item.retries, 0),
  };
}

function mergeGroup(group: readonly RawAttempt[]): IngestTestCase | undefined {
  const first = group[0];
  if (first === undefined) return undefined;
  if (group.length === 1) {
    const parsed = IngestTestCaseSchema.safeParse(first);
    return parsed.success ? parsed.data : undefined;
  }

  const durationMs = group.reduce((sum, item) => sum + item.durationMs, 0);
  const lastFailure = [...group]
    .reverse()
    .find(
      (item) =>
        item.failureMessage !== undefined || item.failureKind !== undefined,
    );
  const filePath = group.find((item) => item.filePath !== undefined)?.filePath;

  const parsed = IngestTestCaseSchema.safeParse({
    workspace: first.workspace,
    suiteName: first.suiteName,
    caseName: first.caseName,
    ...(filePath === undefined ? {} : { filePath }),
    runner: first.runner,
    ...resolveGroup(group),
    durationMs,
    ...(lastFailure?.failureKind === undefined
      ? {}
      : { failureKind: lastFailure.failureKind }),
    ...(lastFailure?.failureMessage === undefined
      ? {}
      : { failureMessage: lastFailure.failureMessage }),
  });
  return parsed.success ? parsed.data : undefined;
}

/** Combines each test's results into one, in first-seen order. */
export function mergeAttempts(
  attempts: readonly RawAttempt[],
): IngestTestCase[] {
  const grouped = new Map<string, RawAttempt[]>();
  const order: string[] = [];

  for (const attempt of attempts) {
    const key = `${attempt.workspace}\0${attempt.suiteName}\0${attempt.caseName}`;
    const existing = grouped.get(key);
    if (existing === undefined) {
      grouped.set(key, [attempt]);
      order.push(key);
    } else {
      existing.push(attempt);
    }
  }

  const results: IngestTestCase[] = [];
  for (const key of order) {
    const group = grouped.get(key);
    const merged = group === undefined ? undefined : mergeGroup(group);
    if (merged !== undefined) results.push(merged);
  }
  return results;
}
