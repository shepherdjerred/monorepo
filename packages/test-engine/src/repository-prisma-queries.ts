import { z } from "zod";
import { Prisma, type PrismaClient } from "#generated/prisma/client.ts";
import type { MatrixRunGroupSummary } from "./repository-matrix.ts";
import type {
  WorkspaceAggregateStat,
  WorkspaceLatestClassAggregate,
} from "./repository-workspaces.ts";
import type { RunExecutionCounts } from "./repository-runs.ts";
import { percent, type OverviewExecutionStats } from "./repository.ts";
import { parseTestClass, parseTriggerKind } from "./shared/classification.ts";
import type {
  FlakyTestRow,
  SlowestTestRow,
  TriggerKind,
} from "./shared/ingest-schema.ts";

const OverviewStatsRowSchema = z.object({
  totalExecutions: z.coerce.number().int(),
  flakyTestCount: z.coerce.number().int(),
});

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
  flakyCount: z.coerce.number().int(),
  p95DurationMs: z.coerce.number().int(),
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

const FlakyRowSchema = z.object({
  testCaseId: z.string(),
  workspace: z.string(),
  suiteName: z.string(),
  caseName: z.string(),
  filePath: z.string().nullable(),
  runner: z.string(),
  lastSeenAt: z.coerce.date(),
  totalExecutions: z.coerce.number().int(),
  flakyExecutions: z.coerce.number().int(),
  failedExecutions: z.coerce.number().int(),
  avgDurationMs: z.coerce.number().int(),
  latestFailureKind: z.string().nullable(),
  latestFailureMessage: z.string().nullable(),
});

const SlowestRowSchema = z.object({
  testCaseId: z.string(),
  workspace: z.string(),
  suiteName: z.string(),
  caseName: z.string(),
  filePath: z.string().nullable(),
  runner: z.string(),
  lastSeenAt: z.coerce.date(),
  executions: z.coerce.number().int(),
  p50DurationMs: z.coerce.number().int(),
  p95DurationMs: z.coerce.number().int(),
  maxDurationMs: z.coerce.number().int(),
  avgDurationMs: z.coerce.number().int(),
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

export async function queryOverviewExecutionStats(
  prisma: PrismaClient,
  cutoff: Date,
  trigger?: TriggerKind,
): Promise<OverviewExecutionStats> {
  const triggerFilter =
    trigger === undefined
      ? Prisma.empty
      : Prisma.sql`AND tr.trigger = ${trigger}`;

  const rawRows: unknown = await prisma.$queryRaw(Prisma.sql`
    SELECT
      COUNT(*)::int AS "totalExecutions",
      COUNT(DISTINCT CASE
        WHEN te.status = 'flaky' OR (te.status = 'passed' AND te.retries > 0)
        THEN te.test_case_id
      END)::int AS "flakyTestCount"
    FROM test_executions te
    JOIN test_runs tr ON tr.id = te.run_id
    WHERE te.created_at >= ${cutoff}
      ${triggerFilter}
  `);

  const rows = z.array(OverviewStatsRowSchema).parse(rawRows);
  return rows[0] ?? { totalExecutions: 0, flakyTestCount: 0 };
}

export type RunMatrixGroups = {
  readonly totalCases: number;
  readonly browserGroup: MatrixRunGroupSummary | null;
  readonly nonBrowserGroup: MatrixRunGroupSummary | null;
};

export async function queryMatrixRunGroups(
  prisma: PrismaClient,
  cutoff: Date,
): Promise<Map<string, RunMatrixGroups>> {
  const rawRows: unknown = await prisma.$queryRaw(Prisma.sql`
    SELECT
      te.run_id AS "runId",
      (tc.runner = 'vitest-browser') AS "isBrowser",
      COUNT(*)::int AS "caseCount",
      BOOL_OR(te.status = 'failed') AS "hasFailed",
      BOOL_OR(te.status = 'flaky' OR (te.status = 'passed' AND te.retries > 0)) AS "hasFlaky"
    FROM test_executions te
    JOIN test_runs tr ON tr.id = te.run_id
    JOIN test_cases tc ON tc.id = te.test_case_id
    WHERE tr.started_at >= ${cutoff}
    GROUP BY te.run_id, (tc.runner = 'vitest-browser')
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

export async function queryWorkspaceStats(
  prisma: PrismaClient,
  cutoff: Date,
): Promise<WorkspaceAggregateStat[]> {
  const rawRows: unknown = await prisma.$queryRaw(Prisma.sql`
    SELECT
      tc.workspace AS "workspace",
      COUNT(*)::int AS "totalExecutions",
      COUNT(DISTINCT CASE
        WHEN te.status = 'flaky' OR (te.status = 'passed' AND te.retries > 0)
        THEN te.test_case_id
      END)::int AS "flakyCount",
      COALESCE(
        PERCENTILE_DISC(0.95) WITHIN GROUP (ORDER BY te.duration_ms)
          FILTER (WHERE te.status <> 'skipped'),
        0
      )::int AS "p95DurationMs"
    FROM test_executions te
    JOIN test_runs tr ON tr.id = te.run_id
    JOIN test_cases tc ON tc.id = te.test_case_id
    WHERE tr.started_at >= ${cutoff}
    GROUP BY tc.workspace
  `);

  return z.array(WorkspaceStatRowSchema).parse(rawRows);
}

export async function queryWorkspaceLatestClasses(
  prisma: PrismaClient,
  cutoff: Date,
): Promise<WorkspaceLatestClassAggregate[]> {
  const rawRows: unknown = await prisma.$queryRaw(Prisma.sql`
    WITH per_ws_run_class AS (
      SELECT
        tc.workspace AS "workspace",
        CASE WHEN tc.runner = 'vitest-browser' THEN 'browser' ELSE tr.test_class END AS "testClass",
        tr.id AS "runId",
        tr.workflow AS "workflow",
        tr.trigger AS "trigger",
        tr.started_at AS "startedAt",
        COUNT(*)::int AS "caseCount",
        BOOL_OR(te.status = 'failed') AS "hasFailed",
        BOOL_OR(te.status = 'flaky' OR (te.status = 'passed' AND te.retries > 0)) AS "hasFlaky"
      FROM test_executions te
      JOIN test_runs tr ON tr.id = te.run_id
      JOIN test_cases tc ON tc.id = te.test_case_id
      WHERE tr.started_at >= ${cutoff}
      GROUP BY
        tc.workspace,
        CASE WHEN tc.runner = 'vitest-browser' THEN 'browser' ELSE tr.test_class END,
        tr.id,
        tr.workflow,
        tr.trigger,
        tr.started_at
    )
    SELECT DISTINCT ON ("workspace", "testClass")
      "workspace",
      "testClass",
      "runId",
      "workflow",
      "trigger",
      "startedAt",
      "caseCount",
      "hasFailed",
      "hasFlaky"
    FROM per_ws_run_class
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

export async function queryFlakyTests(
  prisma: PrismaClient,
  input: {
    readonly cutoff: Date;
    readonly workspace?: string;
    readonly runner?: string;
    readonly limit: number;
  },
): Promise<FlakyTestRow[]> {
  const wsFilter =
    input.workspace === undefined
      ? Prisma.empty
      : Prisma.sql`AND tc.workspace = ${input.workspace}`;
  const runnerFilter =
    input.runner === undefined
      ? Prisma.empty
      : Prisma.sql`AND tc.runner = ${input.runner}`;

  const rawRows: unknown = await prisma.$queryRaw(Prisma.sql`
    WITH agg AS (
      SELECT
        tc.id AS "testCaseId",
        tc.workspace AS "workspace",
        tc.suite_name AS "suiteName",
        tc.case_name AS "caseName",
        tc.file_path AS "filePath",
        tc.runner AS "runner",
        tc.last_seen_at AS "lastSeenAt",
        COUNT(*)::int AS "totalExecutions",
        COUNT(*) FILTER (
          WHERE te.status = 'flaky' OR (te.status = 'passed' AND te.retries > 0)
        )::int AS "flakyExecutions",
        COUNT(*) FILTER (WHERE te.status = 'failed')::int AS "failedExecutions",
        ROUND(AVG(te.duration_ms))::int AS "avgDurationMs"
      FROM test_executions te
      JOIN test_cases tc ON tc.id = te.test_case_id
      WHERE te.created_at >= ${input.cutoff}
        ${wsFilter}
        ${runnerFilter}
      GROUP BY tc.id
      HAVING COUNT(*) FILTER (
        WHERE te.status = 'flaky' OR (te.status = 'passed' AND te.retries > 0)
      ) > 0
    )
    SELECT
      a."testCaseId",
      a."workspace",
      a."suiteName",
      a."caseName",
      a."filePath",
      a."runner",
      a."lastSeenAt",
      a."totalExecutions",
      a."flakyExecutions",
      a."failedExecutions",
      a."avgDurationMs",
      lf.failure_kind AS "latestFailureKind",
      lf.failure_message AS "latestFailureMessage"
    FROM agg a
    LEFT JOIN LATERAL (
      SELECT te2.failure_kind, te2.failure_message
      FROM test_executions te2
      WHERE te2.test_case_id = a."testCaseId"
        AND te2.created_at >= ${input.cutoff}
        AND (te2.failure_message IS NOT NULL OR te2.failure_kind IS NOT NULL)
      ORDER BY te2.created_at DESC
      LIMIT 1
    ) lf ON TRUE
    ORDER BY
      (a."flakyExecutions"::double precision / a."totalExecutions") DESC,
      a."flakyExecutions" DESC,
      a."totalExecutions" DESC
    LIMIT ${input.limit}
  `);

  const rows = z.array(FlakyRowSchema).parse(rawRows);
  return rows.map((row) => ({
    testCaseId: row.testCaseId,
    workspace: row.workspace,
    suiteName: row.suiteName,
    caseName: row.caseName,
    filePath: row.filePath,
    runner: row.runner,
    totalExecutions: row.totalExecutions,
    flakyExecutions: row.flakyExecutions,
    failedExecutions: row.failedExecutions,
    flakeRate: percent(row.flakyExecutions, row.totalExecutions),
    avgDurationMs: row.avgDurationMs,
    lastSeenAt: row.lastSeenAt.toISOString(),
    latestFailureKind: row.latestFailureKind,
    latestFailureMessage: row.latestFailureMessage,
  }));
}

export async function querySlowestTests(
  prisma: PrismaClient,
  input: {
    readonly cutoff: Date;
    readonly workspace?: string;
    readonly runner?: string;
    readonly limit: number;
  },
): Promise<SlowestTestRow[]> {
  const wsFilter =
    input.workspace === undefined
      ? Prisma.empty
      : Prisma.sql`AND tc.workspace = ${input.workspace}`;
  const runnerFilter =
    input.runner === undefined
      ? Prisma.empty
      : Prisma.sql`AND tc.runner = ${input.runner}`;

  const rawRows: unknown = await prisma.$queryRaw(Prisma.sql`
    SELECT
      tc.id AS "testCaseId",
      tc.workspace AS "workspace",
      tc.suite_name AS "suiteName",
      tc.case_name AS "caseName",
      tc.file_path AS "filePath",
      tc.runner AS "runner",
      tc.last_seen_at AS "lastSeenAt",
      COUNT(*)::int AS "executions",
      PERCENTILE_DISC(0.5) WITHIN GROUP (ORDER BY te.duration_ms)::int AS "p50DurationMs",
      PERCENTILE_DISC(0.95) WITHIN GROUP (ORDER BY te.duration_ms)::int AS "p95DurationMs",
      MAX(te.duration_ms)::int AS "maxDurationMs",
      ROUND(AVG(te.duration_ms))::int AS "avgDurationMs"
    FROM test_executions te
    JOIN test_cases tc ON tc.id = te.test_case_id
    WHERE te.created_at >= ${input.cutoff}
      AND te.status <> 'skipped'
      ${wsFilter}
      ${runnerFilter}
    GROUP BY tc.id
    ORDER BY "p95DurationMs" DESC, "avgDurationMs" DESC
    LIMIT ${input.limit}
  `);

  const rows = z.array(SlowestRowSchema).parse(rawRows);
  return rows.map((row) => ({
    testCaseId: row.testCaseId,
    workspace: row.workspace,
    suiteName: row.suiteName,
    caseName: row.caseName,
    filePath: row.filePath,
    runner: row.runner,
    executions: row.executions,
    p50DurationMs: row.p50DurationMs,
    p95DurationMs: row.p95DurationMs,
    maxDurationMs: row.maxDurationMs,
    avgDurationMs: row.avgDurationMs,
    lastSeenAt: row.lastSeenAt.toISOString(),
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
