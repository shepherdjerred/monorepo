import { z } from "zod";
import { Prisma } from "#generated/prisma/client.ts";
import {
  FLAKY_EXECUTION,
  type ReadDb,
} from "@shepherdjerred/test-engine/store/repository-prisma-queries.ts";
import { percent } from "@shepherdjerred/test-engine/store/repository.ts";
import type {
  FlakyTestRow,
  SlowestTestRow,
  TriggerKind,
} from "@shepherdjerred/test-engine/shared/ingest-schema.ts";

const CaseFieldsSchema = z.object({
  testCaseId: z.string(),
  workspace: z.string(),
  suiteName: z.string(),
  caseName: z.string(),
  filePath: z.string().nullable(),
  runner: z.string(),
  lastSeenAt: z.coerce.date(),
});

const FlakyCaseRowSchema = z.object({
  testCaseId: z.string(),
});

const FlakyRowSchema = CaseFieldsSchema.extend({
  totalExecutions: z.coerce.number().int(),
  flakyExecutions: z.coerce.number().int(),
  failedExecutions: z.coerce.number().int(),
  avgDurationMs: z.coerce.number().int(),
  latestFailureKind: z.string().nullable(),
  latestFailureMessage: z.string().nullable(),
});

const SlowestRowSchema = CaseFieldsSchema.extend({
  executions: z.coerce.number().int(),
  p50DurationMs: z.coerce.number().int(),
  p95DurationMs: z.coerce.number().int(),
  maxDurationMs: z.coerce.number().int(),
  avgDurationMs: z.coerce.number().int(),
});

const SlowestRowsSchema = z.array(SlowestRowSchema);

const CASE_FIELDS = Prisma.sql`
  tc.id AS "testCaseId",
  tc.workspace AS "workspace",
  tc.suite_name AS "suiteName",
  tc.case_name AS "caseName",
  tc.file_path AS "filePath",
  tc.runner AS "runner",
  tc.last_seen_at AS "lastSeenAt"`;

export type CaseFilter = {
  readonly cutoff: Date;
  readonly workspace?: string | undefined;
  readonly runner?: string | undefined;
  readonly limit: number;
};

function caseFilterSql(filter: CaseFilter): Prisma.Sql {
  const workspace =
    filter.workspace === undefined
      ? Prisma.empty
      : Prisma.sql`AND tc.workspace = ${filter.workspace}`;
  const runner =
    filter.runner === undefined
      ? Prisma.empty
      : Prisma.sql`AND tc.runner = ${filter.runner}`;
  return Prisma.sql`${workspace} ${runner}`;
}

/** Candidate cases that flaked since `cutoff`. */
export type FlakyCases = {
  readonly cutoff: Date;
  readonly testCaseIds: readonly string[];
};

/** Filters before grouping: flaky rows are a small share of all executions. */
export async function queryFlakyCases(
  db: ReadDb,
  cutoff: Date,
  trigger?: TriggerKind,
): Promise<FlakyCases> {
  const triggerJoin =
    trigger === undefined
      ? Prisma.empty
      : Prisma.sql`JOIN test_runs tr ON tr.id = te.run_id AND tr.trigger = ${trigger}`;
  const rows = z.array(FlakyCaseRowSchema).parse(
    await db.$queryRaw(Prisma.sql`
      SELECT DISTINCT te.test_case_id AS "testCaseId"
      FROM test_executions te
      ${triggerJoin}
      WHERE te.created_at >= ${cutoff} AND ${FLAKY_EXECUTION}
    `),
  );
  return {
    cutoff,
    testCaseIds: rows.map((row) => row.testCaseId),
  };
}

/**
 * Ranks known flaky cases. The LATERAL lookups go through the
 * `(test_case_id, created_at)` index, so only flaky cases are read, and only
 * the `limit` best-ranked ones have their rows fetched. Both `flaky` and
 * `total` are computed in the same snapshot so concurrent run replacements
 * cannot skew counts or produce flake rates above 100%.
 */
export async function queryFlakyTests(
  db: ReadDb,
  cases: FlakyCases,
  filter: Omit<CaseFilter, "cutoff">,
): Promise<FlakyTestRow[]> {
  if (cases.testCaseIds.length === 0) {
    return [];
  }
  const { cutoff } = cases;
  const rawRows: unknown = await db.$queryRaw(Prisma.sql`
    WITH top_flaky AS (
      SELECT f.id, totals.flaky, totals.total
      FROM unnest(
        ${[...cases.testCaseIds]}::text[]
      ) AS f(id)
      JOIN test_cases tc ON tc.id = f.id
      CROSS JOIN LATERAL (
        SELECT
          COUNT(*)::int AS total,
          COUNT(*) FILTER (WHERE ${FLAKY_EXECUTION})::int AS flaky
        FROM test_executions te
        WHERE te.test_case_id = f.id AND te.created_at >= ${cutoff}
      ) totals
      WHERE totals.flaky > 0 AND totals.total > 0 ${caseFilterSql({ ...filter, cutoff })}
      ORDER BY
        totals.flaky::double precision / totals.total DESC,
        totals.flaky DESC,
        totals.total DESC
      LIMIT ${filter.limit}
    )
    SELECT
      ${CASE_FIELDS},
      top.total AS "totalExecutions",
      top.flaky AS "flakyExecutions",
      detail.failed AS "failedExecutions",
      detail.avg_ms AS "avgDurationMs",
      latest.failure_kind AS "latestFailureKind",
      latest.failure_message AS "latestFailureMessage"
    FROM top_flaky top
    JOIN test_cases tc ON tc.id = top.id
    CROSS JOIN LATERAL (
      SELECT
        COUNT(*) FILTER (WHERE te.status = 'failed')::int AS failed,
        ROUND(AVG(te.duration_ms))::int AS avg_ms
      FROM test_executions te
      WHERE te.test_case_id = top.id AND te.created_at >= ${cutoff}
    ) detail
    LEFT JOIN LATERAL (
      SELECT te.failure_kind, te.failure_message
      FROM test_executions te
      WHERE te.test_case_id = top.id
        AND te.created_at >= ${cutoff}
        AND (te.failure_message IS NOT NULL OR te.failure_kind IS NOT NULL)
      ORDER BY te.created_at DESC
      LIMIT 1
    ) latest ON TRUE
    ORDER BY
      top.flaky::double precision / top.total DESC,
      top.flaky DESC,
      top.total DESC
  `);

  return z
    .array(FlakyRowSchema)
    .parse(rawRows)
    .map((row) => ({
      ...row,
      flakeRate: percent(row.flakyExecutions, row.totalExecutions),
      lastSeenAt: row.lastSeenAt.toISOString(),
    }));
}

/** Executions at or above this are read to rank the slowest cases. */
export const SLOW_EXECUTION_MS = 1000;

/**
 * The slowest cases by exact p95, read from slow executions alone.
 *
 * A case's p95 is its k-th longest duration, where k is about 5% of its runs.
 * When that is at least `SLOW_EXECUTION_MS`, the k longest are all slow
 * executions, so sorting those gives the same answer as sorting every run.
 * Cases with a lower p95 are left out; when that leaves fewer than `limit`
 * rows, `querySlowestTests` ranks every case instead.
 */
async function querySlowestAboveThreshold(
  db: ReadDb,
  filter: CaseFilter,
): Promise<unknown> {
  return db.$queryRaw(Prisma.sql`
    WITH slow AS MATERIALIZED (
      SELECT
        te.test_case_id AS id,
        COUNT(*) FILTER (WHERE te.status = 'skipped')::int AS skipped,
        ARRAY_AGG(te.duration_ms ORDER BY te.duration_ms DESC)
          FILTER (WHERE te.status <> 'skipped') AS longest
      FROM test_executions te
      WHERE te.created_at >= ${filter.cutoff}
        AND (te.duration_ms >= ${SLOW_EXECUTION_MS} OR te.status = 'skipped')
      GROUP BY te.test_case_id
    ),
    ranked AS (
      SELECT slow.id, slow.longest[
        runs.total - CEIL(0.95::double precision * runs.total)::int + 1
      ] AS p95
      FROM slow
      CROSS JOIN LATERAL (
        SELECT COUNT(*)::int - slow.skipped AS total
        FROM test_executions te
        WHERE te.test_case_id = slow.id AND te.created_at >= ${filter.cutoff}
      ) runs
      WHERE slow.longest IS NOT NULL
    ),
    top_slow AS (
      SELECT id, p95 FROM ranked WHERE p95 IS NOT NULL
      ORDER BY p95 DESC
      FETCH FIRST (${filter.limit}::int) ROWS WITH TIES
    )
    SELECT
      ${CASE_FIELDS},
      detail.executions AS "executions",
      detail.p50 AS "p50DurationMs",
      top.p95 AS "p95DurationMs",
      detail.max_ms AS "maxDurationMs",
      detail.avg_ms AS "avgDurationMs"
    FROM top_slow top
    JOIN test_cases tc ON tc.id = top.id
    CROSS JOIN LATERAL (
      SELECT
        COUNT(*)::int AS executions,
        PERCENTILE_DISC(0.5) WITHIN GROUP (ORDER BY te.duration_ms)::int AS p50,
        MAX(te.duration_ms)::int AS max_ms,
        ROUND(AVG(te.duration_ms))::int AS avg_ms
      FROM test_executions te
      WHERE te.test_case_id = top.id
        AND te.created_at >= ${filter.cutoff}
        AND te.status <> 'skipped'
    ) detail
    ORDER BY top.p95 DESC, detail.avg_ms DESC
    LIMIT ${filter.limit}
  `);
}

async function querySlowestOfAll(
  db: ReadDb,
  filter: CaseFilter,
): Promise<unknown> {
  // Exact two-stage percentile prefilter: for any non-negative duration sample,
  // p95 <= max and (by Markov's inequality on >= 5% tail) p95 <= 20 * avg.
  // Computing true p95 on the top-limit seed by avg establishes an exact lower
  // bound `min_p95` that narrows PERCENTILE_DISC to about `limit` cases.
  return db.$queryRaw(Prisma.sql`
    WITH stats AS (
      SELECT
        te.test_case_id AS id,
        MAX(te.duration_ms)::int AS max_ms,
        AVG(te.duration_ms) AS avg_ms
      FROM test_executions te
      JOIN test_cases tc ON tc.id = te.test_case_id
      WHERE te.created_at >= ${filter.cutoff}
        AND te.status <> 'skipped'
        ${caseFilterSql(filter)}
      GROUP BY te.test_case_id
    ),
    seed AS (
      SELECT id FROM stats ORDER BY avg_ms DESC LIMIT ${filter.limit}
    ),
    seed_p95 AS (
      SELECT
        PERCENTILE_DISC(0.95) WITHIN GROUP (ORDER BY te.duration_ms)::int AS p95
      FROM seed s
      JOIN test_executions te ON te.test_case_id = s.id
        AND te.created_at >= ${filter.cutoff}
        AND te.status <> 'skipped'
      GROUP BY te.test_case_id
    ),
    threshold AS (
      SELECT COALESCE(
        (
          SELECT p95 FROM seed_p95
          ORDER BY p95 DESC OFFSET ${Math.max(0, filter.limit - 1)} LIMIT 1
        ),
        0
      ) AS min_p95
    )
    SELECT
      ${CASE_FIELDS},
      COUNT(*)::int AS "executions",
      PERCENTILE_DISC(0.5) WITHIN GROUP (ORDER BY te.duration_ms)::int AS "p50DurationMs",
      PERCENTILE_DISC(0.95) WITHIN GROUP (ORDER BY te.duration_ms)::int AS "p95DurationMs",
      MAX(te.duration_ms)::int AS "maxDurationMs",
      ROUND(AVG(te.duration_ms))::int AS "avgDurationMs"
    FROM stats s
    CROSS JOIN threshold t
    JOIN test_executions te ON te.test_case_id = s.id
      AND te.created_at >= ${filter.cutoff}
      AND te.status <> 'skipped'
    JOIN test_cases tc ON tc.id = s.id
    WHERE s.max_ms >= t.min_p95 AND s.avg_ms * 20 >= t.min_p95
    GROUP BY tc.id
    ORDER BY "p95DurationMs" DESC, "avgDurationMs" DESC
    LIMIT ${filter.limit}
  `);
}

export async function querySlowestTests(
  db: ReadDb,
  filter: CaseFilter,
): Promise<SlowestTestRow[]> {
  // One workspace or runner rarely has `limit` slow cases, so trying the
  // threshold first would usually just add a second scan.
  const filtered =
    filter.workspace !== undefined || filter.runner !== undefined;
  let rows = filtered
    ? []
    : SlowestRowsSchema.parse(await querySlowestAboveThreshold(db, filter));
  if (rows.length < filter.limit) {
    rows = SlowestRowsSchema.parse(await querySlowestOfAll(db, filter));
  }
  return rows.map((row) => ({
    ...row,
    lastSeenAt: row.lastSeenAt.toISOString(),
  }));
}
