import { Prisma } from "#generated/prisma/client.ts";
import { z } from "zod";

/** `test_day_stats.over_ms` counts a day's runs at least this long, in order. */
export const OVER_MS = [
  125, 250, 500, 1000, 2000, 4000, 8000, 16_000, 32_000,
] as const;

const RAN = Prisma.sql`te.status <> 'skipped'`;
const PASSED = Prisma.sql`te.status = 'passed'`;
const FAILED = Prisma.sql`te.status = 'failed'`;
const FLAKY = Prisma.sql`te.status = 'flaky'`;

/**
 * Each ran duration's bucket is about 10% wide. Skipped results have none.
 * Adding 1 to the longest duration a column can hold overflows an integer.
 */
const BUCKET = Prisma.sql`
  CASE WHEN ${RAN}
    THEN FLOOR(LN(te.duration_ms::float8 + 1) / LN(1.1))::smallint
  END`;

/** One row per test and UTC day, for the stored results that `where` picks. */
export function dayTotals(where: Prisma.Sql): Prisma.Sql {
  const over = OVER_MS.map(
    (ms) =>
      Prisma.sql`COUNT(*) FILTER (WHERE ${RAN} AND te.duration_ms >= ${ms}::int)`,
  );
  return Prisma.sql`
    SELECT
      te.test_case_id,
      (te.created_at AT TIME ZONE 'UTC')::date AS day,
      COUNT(*)::int AS total,
      (COUNT(*) FILTER (WHERE ${PASSED}))::int AS passed,
      (COUNT(*) FILTER (WHERE ${FAILED}))::int AS failed,
      (COUNT(*) FILTER (WHERE ${FLAKY}))::int AS flaky,
      (COUNT(*) FILTER (WHERE NOT (${RAN})))::int AS skipped,
      COALESCE(SUM(te.duration_ms) FILTER (WHERE ${RAN}), 0)::bigint AS sum_ms,
      COALESCE(MAX(te.duration_ms) FILTER (WHERE ${RAN}), 0)::int AS max_ms,
      ARRAY[${Prisma.join(over)}]::int[] AS over_ms
    FROM test_executions te
    WHERE ${where}
    GROUP BY te.test_case_id, day`;
}

const ofRun = (runId: string) => Prisma.sql`te.run_id = ${runId}`;

/**
 * Whether the summaries hold the results a run has now.
 *
 * `stale` means a release without summaries replaced a summarised run. The
 * results it had counted are gone, so only recounting can fix that: the day in
 * `summarised_day`, and the run's day now if it changed.
 */
type SummaryState = "missing" | "current" | "stale";

const StateRowsSchema = z.tuple([
  z.object({ state: z.enum(["missing", "current", "stale"]) }),
]);

/** Locks an existing run until the transaction ends. */
export async function lockRunSummaryState(
  tx: Prisma.TransactionClient,
  run: { readonly pipelineNumber: number; readonly workflow: string },
): Promise<SummaryState> {
  const [{ state }] = StateRowsSchema.parse(
    await tx.$queryRaw(Prisma.sql`
      SELECT CASE
        WHEN summarised_ingest_at IS NULL THEN 'missing'
        WHEN summarised_ingest_at = ingested_at THEN 'current'
        ELSE 'stale'
      END AS state
      FROM test_runs
      WHERE pipeline_number = ${run.pipelineNumber}
        AND workflow = ${run.workflow}
      FOR UPDATE
    `),
  );
  return state;
}

/**
 * Saves the daily totals a replacement is about to delete.
 *
 * They are subtracted at the end instead of here. Daily rows are shared between
 * uploads, so changing them now would block the others until this one commits.
 */
export async function keepReplacedTotals(
  tx: Prisma.TransactionClient,
  runId: string,
): Promise<void> {
  await tx.$executeRaw(Prisma.sql`
    CREATE TEMP TABLE replaced_day_totals ON COMMIT DROP AS ${dayTotals(ofRun(runId))}
  `);
}

export async function writeWorkspaceStats(
  tx: { readonly $executeRaw: (query: Prisma.Sql) => Promise<number> },
  runId: string,
): Promise<void> {
  await tx.$executeRaw(
    Prisma.sql`DELETE FROM run_workspace_stats WHERE run_id = ${runId}`,
  );
  await tx.$executeRaw(Prisma.sql`
    INSERT INTO run_workspace_stats (run_id, workspace, is_browser, total,
      passed, failed, flaky, skipped, buckets, bucket_counts)
    WITH results AS (
      SELECT tc.workspace, tc.runner = 'vitest-browser' AS is_browser,
        ${BUCKET} AS bucket, te.status
      FROM test_executions te
      JOIN test_cases tc ON tc.id = te.test_case_id
      WHERE te.run_id = ${runId}
    ),
    by_bucket AS (
      SELECT te.workspace, te.is_browser, te.bucket,
        COUNT(*) AS total,
        COUNT(*) FILTER (WHERE ${PASSED}) AS passed,
        COUNT(*) FILTER (WHERE ${FAILED}) AS failed,
        COUNT(*) FILTER (WHERE ${FLAKY}) AS flaky
      FROM results te
      GROUP BY te.workspace, te.is_browser, te.bucket
    )
    SELECT ${runId}, workspace, is_browser, SUM(total), SUM(passed),
      SUM(failed), SUM(flaky),
      COALESCE(SUM(total) FILTER (WHERE bucket IS NULL), 0),
      COALESCE(ARRAY_AGG(bucket ORDER BY bucket)
        FILTER (WHERE bucket IS NOT NULL), '{}'),
      COALESCE(ARRAY_AGG(total::int ORDER BY bucket)
        FILTER (WHERE bucket IS NOT NULL), '{}')
    FROM by_bucket
    GROUP BY workspace, is_browser
  `);
}

async function changeDayStats(
  tx: Prisma.TransactionClient,
  runId: string,
  replaced: boolean,
): Promise<void> {
  const added = dayTotals(ofRun(runId));
  const negatedOver = OVER_MS.map(
    (_, index) => Prisma.sql`-over_ms[${index + 1}::int]`,
  );
  const changes = replaced
    ? Prisma.sql`
        ${added}
        UNION ALL
        SELECT test_case_id, day, -total, -passed, -failed, -flaky, -skipped,
          -sum_ms, max_ms, ARRAY[${Prisma.join(negatedOver)}]
        FROM replaced_day_totals`
    : added;
  const over = OVER_MS.map(
    (_, index) => Prisma.sql`SUM(over_ms[${index + 1}::int])`,
  );
  const mergedOver = OVER_MS.map(
    (_, index) =>
      Prisma.sql`s.over_ms[${index + 1}::int] + EXCLUDED.over_ms[${index + 1}::int]`,
  );
  // Every upload changes daily rows in the same order, so two that share tests
  // wait for each other instead of deadlocking.
  await tx.$executeRaw(Prisma.sql`
    INSERT INTO test_day_stats AS s (test_case_id, day, total, passed, failed,
      flaky, skipped, sum_ms, max_ms, over_ms)
    SELECT test_case_id, day, SUM(total), SUM(passed), SUM(failed), SUM(flaky),
      SUM(skipped), SUM(sum_ms), MAX(max_ms), ARRAY[${Prisma.join(over)}]::int[]
    FROM (${changes}) changes
    GROUP BY test_case_id, day
    ORDER BY test_case_id COLLATE "C", day
    ON CONFLICT (test_case_id, day) DO UPDATE SET
      total = s.total + EXCLUDED.total,
      passed = s.passed + EXCLUDED.passed,
      failed = s.failed + EXCLUDED.failed,
      flaky = s.flaky + EXCLUDED.flaky,
      skipped = s.skipped + EXCLUDED.skipped,
      sum_ms = s.sum_ms + EXCLUDED.sum_ms,
      max_ms = GREATEST(s.max_ms, EXCLUDED.max_ms),
      over_ms = ARRAY[${Prisma.join(mergedOver)}]
  `);
}

/**
 * Counts a run's stored results in both summary tables.
 *
 * `previous` is the state before this upload, or `undefined` for a new run. A
 * `current` run needs `keepReplacedTotals` first. A `stale` one stays stale.
 */
export async function summariseRun(
  tx: Prisma.TransactionClient,
  runId: string,
  previous: SummaryState | undefined,
): Promise<void> {
  if (previous === "stale") {
    return;
  }
  await writeWorkspaceStats(tx, runId);
  await changeDayStats(tx, runId, previous === "current");
  await tx.$executeRaw(Prisma.sql`
    UPDATE test_runs SET summarised_ingest_at = ingested_at,
      summarised_day = (started_at AT TIME ZONE 'UTC')::date
    WHERE id = ${runId}
  `);
}
