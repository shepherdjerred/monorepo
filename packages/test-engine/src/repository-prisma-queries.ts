import { z } from "zod";
import { Prisma, type PrismaClient } from "#generated/prisma/client.ts";
import type { MatrixRunGroupSummary } from "./repository-matrix.ts";
import type {
  WorkspaceAggregateStat,
  WorkspaceLatestClassAggregate,
} from "./repository-workspaces.ts";
import type { RunExecutionCounts } from "./repository-runs.ts";
import { parseTestClass, parseTriggerKind } from "./shared/classification.ts";
import type { TriggerKind } from "./shared/ingest-schema.ts";

/** The raw-SQL half of a Prisma client or of one of its transactions. */
export type ReadDb = {
  readonly $queryRaw: (query: Prisma.Sql) => PromiseLike<unknown>;
};

/** SQL twin of `isFlakyExecution` for a `test_executions te` row. */
export const FLAKY_EXECUTION = Prisma.sql`(te.status = 'flaky' OR (te.status = 'passed' AND te.retries > 0))`;

const CountRowSchema = z.tuple([z.object({ total: z.coerce.number().int() })]);

const MatrixGroupRowSchema = z.object({
  runId: z.string(),
  isBrowser: z.boolean(),
  caseCount: z.coerce.number().int(),
  hasFailed: z.boolean(),
  hasFlaky: z.boolean(),
});

const WorkspaceStatRowSchema = z.object({
  workspace: z.string(),
  totalExecutions: z.coerce.number().int(),
  p95DurationMs: z.coerce.number().int(),
});

const WorkspaceCountRowSchema = z.object({
  workspace: z.string(),
  count: z.coerce.number().int(),
});

const WorkspaceLatestClassRowSchema = z.object({
  workspace: z.string(),
  testClass: z.string(),
  runId: z.string(),
  workflow: z.string(),
  trigger: z.string(),
  startedAt: z.coerce.date(),
  caseCount: z.coerce.number().int(),
  hasFailed: z.boolean(),
  hasFlaky: z.boolean(),
});

const RunCountsRowSchema = z.object({
  runId: z.string(),
  totalCases: z.coerce.number().int(),
  passedCases: z.coerce.number().int(),
  failedCases: z.coerce.number().int(),
  flakyCases: z.coerce.number().int(),
  skippedCases: z.coerce.number().int(),
});

function groupStatus(
  hasFailed: boolean,
  hasFlaky: boolean,
): "passed" | "failed" | "flaky" {
  if (hasFailed) {
    return "failed";
  }
  return hasFlaky ? "flaky" : "passed";
}

/** Counts executions without touching the table when `trigger` is omitted. */
export async function queryExecutionCount(
  db: ReadDb,
  cutoff: Date,
  trigger?: TriggerKind,
): Promise<number> {
  const triggerJoin =
    trigger === undefined
      ? Prisma.empty
      : Prisma.sql`JOIN test_runs tr ON tr.id = te.run_id AND tr.trigger = ${trigger}`;
  const [{ total }] = CountRowSchema.parse(
    await db.$queryRaw(Prisma.sql`
      SELECT COUNT(*)::int AS "total"
      FROM test_executions te
      ${triggerJoin}
      WHERE te.created_at >= ${cutoff}
    `),
  );
  return total;
}

/** Prisma's `distinct` would load every test case and compare them in memory. */
export async function queryWorkspaceNames(db: ReadDb): Promise<string[]> {
  const rows = z.array(z.object({ workspace: z.string() })).parse(
    await db.$queryRaw(Prisma.sql`
      SELECT DISTINCT tc.workspace AS "workspace"
      FROM test_cases tc
      ORDER BY "workspace"
    `),
  );
  return rows.map((row) => row.workspace);
}

export type RunMatrixGroups = {
  readonly totalCases: number;
  readonly browserGroup: MatrixRunGroupSummary | null;
  readonly nonBrowserGroup: MatrixRunGroupSummary | null;
};

/**
 * Per-run case counts and status, split by browser and other runners.
 *
 * LATERAL makes PostgreSQL look each run up through the `run_id` index. Joined
 * the ordinary way it scans every stored execution instead.
 */
export async function queryMatrixRunGroups(
  db: ReadDb,
  runIds: readonly string[],
): Promise<Map<string, RunMatrixGroups>> {
  const rawRows: unknown = await db.$queryRaw(Prisma.sql`
    SELECT run.id AS "runId", grouped.*
    FROM unnest(${[...runIds]}::text[]) AS run(id)
    CROSS JOIN LATERAL (
      SELECT
        (tc.runner = 'vitest-browser') AS "isBrowser",
        COUNT(*)::int AS "caseCount",
        BOOL_OR(te.status = 'failed') AS "hasFailed",
        BOOL_OR(${FLAKY_EXECUTION}) AS "hasFlaky"
      FROM test_executions te
      JOIN test_cases tc ON tc.id = te.test_case_id
      WHERE te.run_id = run.id
      GROUP BY (tc.runner = 'vitest-browser')
    ) grouped
  `);

  const rows = z.array(MatrixGroupRowSchema).parse(rawRows);
  const byRun = new Map<
    string,
    {
      totalCases: number;
      browserGroup: MatrixRunGroupSummary | null;
      nonBrowserGroup: MatrixRunGroupSummary | null;
    }
  >();

  for (const row of rows) {
    let entry = byRun.get(row.runId);
    if (entry === undefined) {
      entry = { totalCases: 0, browserGroup: null, nonBrowserGroup: null };
      byRun.set(row.runId, entry);
    }
    entry.totalCases += row.caseCount;
    const summary: MatrixRunGroupSummary = {
      caseCount: row.caseCount,
      status: groupStatus(row.hasFailed, row.hasFlaky),
    };
    if (row.isBrowser) {
      entry.browserGroup = summary;
    } else {
      entry.nonBrowserGroup = summary;
    }
  }

  return byRun;
}

/**
 * Execution totals and exact p95 per workspace. Counting each distinct duration
 * first leaves about 100k rows to rank instead of sorting every execution.
 */
export async function queryWorkspaceStats(
  db: ReadDb,
  cutoff: Date,
): Promise<Omit<WorkspaceAggregateStat, "flakyCount">[]> {
  const rawRows: unknown = await db.$queryRaw(Prisma.sql`
    WITH durations AS (
      SELECT
        tc.workspace,
        te.duration_ms,
        COUNT(*) AS executions,
        COUNT(*) FILTER (WHERE te.status <> 'skipped') AS ran
      FROM test_executions te
      JOIN test_cases tc ON tc.id = te.test_case_id
      WHERE te.created_at >= ${cutoff}
      GROUP BY tc.workspace, te.duration_ms
    ),
    ranked AS (
      SELECT
        *,
        SUM(ran) OVER (PARTITION BY workspace ORDER BY duration_ms) AS rank,
        SUM(ran) OVER (PARTITION BY workspace) AS total_ran
      FROM durations
    )
    SELECT
      workspace AS "workspace",
      SUM(executions)::int AS "totalExecutions",
      COALESCE(
        MIN(duration_ms) FILTER (
          WHERE ran > 0
            AND rank >= CEIL(0.95::double precision * total_ran::double precision)
        ),
        0
      )::int AS "p95DurationMs"
    FROM ranked
    GROUP BY workspace
  `);

  return z.array(WorkspaceStatRowSchema).parse(rawRows);
}

export async function queryFlakyCasesByWorkspace(
  db: ReadDb,
  testCaseIds: readonly string[],
): Promise<Map<string, number>> {
  const rows = z.array(WorkspaceCountRowSchema).parse(
    await db.$queryRaw(Prisma.sql`
      SELECT tc.workspace AS "workspace", COUNT(*)::int AS "count"
      FROM test_cases tc
      WHERE tc.id = ANY(${[...testCaseIds]}::text[])
      GROUP BY tc.workspace
    `),
  );
  return new Map(rows.map((row) => [row.workspace, row.count]));
}

export async function queryWorkspaceLatestClasses(
  db: ReadDb,
  cutoff: Date,
): Promise<WorkspaceLatestClassAggregate[]> {
  const rawRows: unknown = await db.$queryRaw(Prisma.sql`
    WITH per_run AS (
      SELECT
        te.run_id,
        tc.workspace,
        (tc.runner = 'vitest-browser') AS is_browser,
        COUNT(*) AS cases,
        BOOL_OR(te.status = 'failed') AS has_failed,
        BOOL_OR(${FLAKY_EXECUTION}) AS has_flaky
      FROM test_executions te
      JOIN test_cases tc ON tc.id = te.test_case_id
      WHERE te.created_at >= ${cutoff}
      GROUP BY te.run_id, tc.workspace, (tc.runner = 'vitest-browser')
    ),
    per_class AS (
      SELECT
        pr.workspace AS "workspace",
        CASE WHEN pr.is_browser THEN 'browser' ELSE tr.test_class END AS "testClass",
        tr.id AS "runId",
        tr.workflow AS "workflow",
        tr.trigger AS "trigger",
        tr.started_at AS "startedAt",
        SUM(pr.cases)::int AS "caseCount",
        BOOL_OR(pr.has_failed) AS "hasFailed",
        BOOL_OR(pr.has_flaky) AS "hasFlaky"
      FROM per_run pr
      JOIN test_runs tr ON tr.id = pr.run_id
      GROUP BY 1, 2, tr.id
    )
    SELECT DISTINCT ON ("workspace", "testClass") *
    FROM per_class
    ORDER BY "workspace", "testClass", "startedAt" DESC
  `);

  const rows = z.array(WorkspaceLatestClassRowSchema).parse(rawRows);
  return rows.map((row) => ({
    workspace: row.workspace,
    testClass: parseTestClass(row.testClass),
    status: groupStatus(row.hasFailed, row.hasFlaky),
    workflow: row.workflow,
    trigger: parseTriggerKind(row.trigger),
    runId: row.runId,
    caseCount: row.caseCount,
    startedAt: row.startedAt,
  }));
}

export const EMPTY_RUN_COUNTS: RunExecutionCounts = {
  totalCases: 0,
  passedCases: 0,
  failedCases: 0,
  flakyCases: 0,
  skippedCases: 0,
};

export async function queryRunExecutionCounts(
  prisma: PrismaClient,
  runIds: readonly string[],
): Promise<Map<string, RunExecutionCounts>> {
  if (runIds.length === 0) {
    return new Map();
  }

  const rawRows: unknown = await prisma.$queryRaw(Prisma.sql`
    SELECT
      te.run_id AS "runId",
      COUNT(*)::int AS "totalCases",
      COUNT(*) FILTER (
        WHERE te.status = 'flaky' OR (te.status = 'passed' AND te.retries > 0)
      )::int AS "flakyCases",
      COUNT(*) FILTER (
        WHERE te.status = 'passed' AND te.retries = 0
      )::int AS "passedCases",
      COUNT(*) FILTER (WHERE te.status = 'failed')::int AS "failedCases",
      COUNT(*) FILTER (WHERE te.status = 'skipped')::int AS "skippedCases"
    FROM test_executions te
    WHERE te.run_id IN (${Prisma.join(runIds)})
    GROUP BY te.run_id
  `);

  const rows = z.array(RunCountsRowSchema).parse(rawRows);
  return new Map(rows.map((row) => [row.runId, row]));
}
