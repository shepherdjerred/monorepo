import { Prisma, type PrismaClient } from "#generated/prisma/client.ts";
import { z } from "zod";
import { TRANSACTION_OPTIONS } from "@shepherdjerred/test-engine/db.ts";
import {
  dayTotals,
  summariseRun,
  writeWorkspaceStats,
} from "@shepherdjerred/test-engine/store/repository-prisma-summaries.ts";

const IdRowsSchema = z.array(z.object({ id: z.string() }));
const CountRowsSchema = z.tuple([z.object({ count: z.coerce.number().int() })]);
const CountedRowsSchema = z.array(
  z.object({ id: z.string(), countedDay: z.iso.date() }),
);
const DayRowsSchema = z.array(z.object({ day: z.iso.date() }));

const day = z.iso.date();

/** A UTC day's first instant, and the next one's. */
function dayBounds(value: string): { readonly from: Date; readonly to: Date } {
  const from = new Date(`${day.parse(value)}T00:00:00.000Z`);
  return { from, to: new Date(from.getTime() + 86_400_000) };
}

/**
 * Counts up to `limit` runs that were stored before the summaries existed,
 * newest first, from one UTC day if `value` is given. Each run commits by itself, so uploads wait for one run at most
 * and stopping halfway loses nothing.
 */
export async function summariseMissingRuns(
  prisma: PrismaClient,
  limit: number,
  value?: string,
): Promise<{ readonly counted: number; readonly remaining: number }> {
  const bounds = value === undefined ? undefined : dayBounds(value);
  const missing =
    bounds === undefined
      ? Prisma.sql`summarised_ingest_at IS NULL`
      : Prisma.sql`summarised_ingest_at IS NULL
          AND started_at >= ${bounds.from} AND started_at < ${bounds.to}`;
  const runs = IdRowsSchema.parse(
    await prisma.$queryRaw(Prisma.sql`
      SELECT id FROM test_runs WHERE ${missing}
      ORDER BY started_at DESC, id LIMIT ${limit}
    `),
  );
  let counted = 0;
  for (const { id } of runs) {
    counted += await prisma.$transaction(async (tx) => {
      // An upload that is replacing this run counts it itself.
      const locked = IdRowsSchema.parse(
        await tx.$queryRaw(Prisma.sql`
          SELECT id FROM test_runs
          WHERE id = ${id} AND summarised_ingest_at IS NULL
          FOR UPDATE SKIP LOCKED
        `),
      );
      if (locked.length === 0) {
        return 0;
      }
      await summariseRun(tx, id, "missing");
      return 1;
    }, TRANSACTION_OPTIONS);
  }
  const [{ count }] = CountRowsSchema.parse(
    await prisma.$queryRaw(Prisma.sql`
      SELECT COUNT(*) AS count FROM test_runs WHERE ${missing}
    `),
  );
  return { counted, remaining: count };
}

/** Every UTC day that has a run or a daily summary, oldest first. */
export async function listResultDays(prisma: PrismaClient): Promise<string[]> {
  const rows = DayRowsSchema.parse(
    await prisma.$queryRaw(Prisma.sql`
      SELECT (started_at AT TIME ZONE 'UTC')::date::text AS day FROM test_runs
      UNION
      SELECT DISTINCT day::text FROM test_day_stats
      ORDER BY day
    `),
  );
  return rows.map((row) => row.day);
}

/**
 * The UTC days whose summaries differ from their stored results.
 *
 * Reads one day at a time: a day has several hundred thousand results. A run
 * that isn't counted yet makes its day differ.
 */
export async function findDifferingDays(
  prisma: PrismaClient,
  days: readonly string[],
): Promise<string[]> {
  const differing: string[] = [];
  for (const value of days) {
    const { from, to } = dayBounds(value);
    const rows = DayRowsSchema.parse(
      await prisma.$queryRaw(Prisma.sql`
        WITH expected AS (${dayTotals(
          Prisma.sql`te.created_at >= ${from} AND te.created_at < ${to}`,
        )})
        SELECT ${value} AS day
        WHERE EXISTS (
          SELECT 1
          FROM expected e
          FULL JOIN (
            SELECT * FROM test_day_stats WHERE day = ${value}::date
          ) s USING (test_case_id, day)
          WHERE (COALESCE(s.total, 0) <> 0 OR e.total IS NOT NULL)
            AND ((e.total, e.passed, e.failed, e.flaky, e.skipped, e.sum_ms,
                e.over_ms)
              IS DISTINCT FROM (s.total, s.passed, s.failed, s.flaky, s.skipped,
                s.sum_ms, s.over_ms)
              OR s.max_ms < e.max_ms)
        ) OR EXISTS (
          SELECT 1 FROM test_runs
          WHERE started_at >= ${from} AND started_at < ${to}
            AND summarised_ingest_at IS DISTINCT FROM ingested_at
        )
      `),
    );
    differing.push(...rows.map((row) => row.day));
  }
  return differing;
}

/**
 * Counts one UTC day again from its stored results.
 *
 * Rewrites `run_workspace_stats` for every already-counted run on the day (not
 * only stale ones) so runs summarized before a counting-rule change (such as
 * #7317's flaky definition) are updated alongside `test_day_stats`. A release
 * without summaries may also have moved a counted run to this day; its old day
 * is counted again too, because afterwards nothing remembers that day.
 *
 * It holds the table lock that uploads need for their last step, so they wait
 * until it commits. Results of runs that aren't counted yet stay out: counting
 * those runs adds them.
 */
type RecountTransaction = {
  readonly $queryRaw: (query: Prisma.Sql) => Promise<unknown>;
  readonly $executeRaw: (query: Prisma.Sql) => Promise<number>;
};

type RecountDatabase = {
  readonly $transaction: <T>(
    fn: (tx: RecountTransaction) => Promise<T>,
    options?: typeof TRANSACTION_OPTIONS,
  ) => Promise<T>;
};

export async function recountDay(
  prisma: RecountDatabase,
  value: string,
): Promise<void> {
  const { from, to } = dayBounds(value);
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw(
      Prisma.sql`LOCK TABLE test_day_stats IN SHARE ROW EXCLUSIVE MODE`,
    );
    // Locked, so nothing replaces their results before they are counted.
    const counted = CountedRowsSchema.parse(
      await tx.$queryRaw(Prisma.sql`
        SELECT id, summarised_day::text AS "countedDay" FROM test_runs
        WHERE started_at >= ${from} AND started_at < ${to}
          AND summarised_ingest_at IS NOT NULL
        ORDER BY id
        FOR UPDATE
      `),
    );
    for (const { id } of counted) {
      await writeWorkspaceStats(tx, id);
    }
    const days = new Set([value, ...counted.map((run) => run.countedDay)]);
    for (const countedDay of days) {
      const bounds = dayBounds(countedDay);
      await tx.$executeRaw(
        Prisma.sql`DELETE FROM test_day_stats WHERE day = ${countedDay}::date`,
      );
      await tx.$executeRaw(Prisma.sql`
        INSERT INTO test_day_stats (test_case_id, day, total, passed, failed,
          flaky, skipped, sum_ms, max_ms, over_ms)
        ${dayTotals(Prisma.sql`
          te.created_at >= ${bounds.from} AND te.created_at < ${bounds.to}
          AND te.run_id IN (
            SELECT id FROM test_runs WHERE summarised_ingest_at IS NOT NULL
          )`)}
      `);
    }
    await tx.$executeRaw(Prisma.sql`
      UPDATE test_runs SET summarised_ingest_at = ingested_at,
        summarised_day = ${value}::date
      WHERE id = ANY(${counted.map(({ id }) => id)}::text[])
        AND (summarised_ingest_at IS DISTINCT FROM ingested_at
          OR summarised_day IS DISTINCT FROM ${value}::date)
    `);
  }, TRANSACTION_OPTIONS);
}
