import { z } from "zod";
import { Prisma } from "#generated/prisma/client.ts";
import {
  buildRetentionResult,
  computeRetentionCutoff,
  type RetentionPruneRequest,
  type RetentionPruneResult,
} from "./contract.ts";

const RunIdRowsSchema = z.array(z.object({ id: z.string() }));
const CountRowsSchema = z.array(z.object({ count: z.coerce.number().int() }));

type RawQueryExecutor = {
  readonly $queryRaw: (query: Prisma.Sql) => Promise<unknown>;
};

export type RetentionPrismaClient = RawQueryExecutor & {
  readonly $transaction: <T>(
    fn: (tx: RawQueryExecutor) => Promise<T>,
  ) => Promise<T>;
};

function buildRunPredicates(
  cutoff: Date,
  excludedRunIds: readonly string[],
): Prisma.Sql {
  const excludedFilter =
    excludedRunIds.length === 0
      ? Prisma.empty
      : Prisma.sql`AND NOT ("id" = ANY(${excludedRunIds}::text[]))`;
  return Prisma.sql`"started_at" < ${cutoff} ${excludedFilter}`;
}

async function selectCandidateRunIds(
  exec: RawQueryExecutor,
  predicates: Prisma.Sql,
  limitPlusOne: number,
  lock: boolean,
): Promise<readonly string[]> {
  const rows = RunIdRowsSchema.parse(
    await exec.$queryRaw(Prisma.sql`
      SELECT "id"
      FROM "test_runs"
      WHERE ${predicates}
      ORDER BY "started_at" ASC, "id" ASC
      LIMIT ${limitPlusOne}
      ${lock ? Prisma.sql`FOR UPDATE SKIP LOCKED` : Prisma.empty}
    `),
  );
  return rows.map((row) => row.id);
}

async function countChildExecutions(
  exec: RawQueryExecutor,
  runIds: readonly string[],
): Promise<number> {
  const rows = CountRowsSchema.parse(
    await exec.$queryRaw(Prisma.sql`
      SELECT COUNT(*)::int AS count
      FROM "test_executions"
      WHERE "run_id" = ANY(${runIds}::text[])
    `),
  );
  return rows[0]?.count ?? 0;
}

/**
 * Prunes old `test_runs` rows (and cascades to `test_executions`,
 * `coverage_runs`, `workspace_coverages`, and `run_workspace_stats`).
 *
 * `test_cases` and `test_day_stats` are preserved so test identities and daily
 * aggregates remain intact.
 *
 * - `dryRun: true` runs read-only SELECTs without opening a write transaction
 *   or taking row locks.
 * - `dryRun: false` runs inside `prisma.$transaction`, locks candidate runs with
 *   `FOR UPDATE SKIP LOCKED`, and re-verifies the cutoff/exclusion predicates
 *   on `DELETE ... RETURNING "id"`.
 */
export async function pruneRetentionInPrisma(
  prisma: RetentionPrismaClient,
  input: RetentionPruneRequest,
  now = new Date(),
): Promise<RetentionPruneResult> {
  const cutoff = computeRetentionCutoff(input.retentionDays, now);
  const predicates = buildRunPredicates(cutoff, input.excludedRunIds);
  const limitPlusOne = input.batchLimit + 1;
  const meta = {
    dryRun: input.dryRun,
    retentionDays: input.retentionDays,
    cutoff,
    batchLimit: input.batchLimit,
  };

  if (input.dryRun) {
    const candidates = await selectCandidateRunIds(
      prisma,
      predicates,
      limitPlusOne,
      false,
    );
    const hasMore = candidates.length > input.batchLimit;
    const batch = hasMore ? candidates.slice(0, input.batchLimit) : candidates;
    const matchedExecutionCount =
      batch.length === 0 ? 0 : await countChildExecutions(prisma, batch);

    return buildRetentionResult({
      ...meta,
      matchedRunCount: batch.length,
      deletedRunCount: 0,
      matchedExecutionCount,
      deletedExecutionCount: 0,
      hasMore,
      runIds: batch,
    });
  }

  return prisma.$transaction(async (tx) => {
    const locked = await selectCandidateRunIds(
      tx,
      predicates,
      limitPlusOne,
      true,
    );
    const hasMore = locked.length > input.batchLimit;
    const batch = hasMore ? locked.slice(0, input.batchLimit) : locked;

    if (batch.length === 0) {
      return buildRetentionResult({
        ...meta,
        matchedRunCount: 0,
        deletedRunCount: 0,
        matchedExecutionCount: 0,
        deletedExecutionCount: 0,
        hasMore: false,
        runIds: [],
      });
    }

    const matchedExecutionCount = await countChildExecutions(tx, batch);
    const deleted = RunIdRowsSchema.parse(
      await tx.$queryRaw(Prisma.sql`
        DELETE FROM "test_runs"
        WHERE "id" = ANY(${batch}::text[])
        AND ${predicates}
        RETURNING "id"
      `),
    );

    return buildRetentionResult({
      ...meta,
      matchedRunCount: batch.length,
      deletedRunCount: deleted.length,
      matchedExecutionCount,
      deletedExecutionCount: deleted.length === 0 ? 0 : matchedExecutionCount,
      hasMore,
      runIds: deleted.map((row) => row.id),
    });
  });
}
