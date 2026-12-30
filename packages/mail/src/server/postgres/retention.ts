import { z } from "zod";
import type { AdminRetentionResponse } from "@shepherdjerred/mail/shared/contract.ts";
import {
  buildRetentionDeleteResult,
  buildRetentionDryRunResult,
  isRetentionEligibleRow,
  normalizeRetentionOptions,
  type RetentionRunOptions,
} from "@shepherdjerred/mail/server/store-types.ts";
import { join, sql, type Sql } from "./sql.ts";

const WRITE_TRANSACTION = { maxWait: 30_000, timeout: 60_000 } as const;

const IdRowsSchema = z.array(z.object({ id: z.string() }));
const LockedRetentionRowsSchema = z.array(
  z.object({
    id: z.string(),
    status: z.string(),
    createdAt: z.string(),
    updatedAt: z.string(),
  }),
);
const RemainingRowsSchema = z.array(z.object({ more: z.unknown() }));

type RetentionQueryClient = {
  readonly $queryRaw: (query: Sql) => Promise<unknown>;
};

type RetentionPrismaClient = RetentionQueryClient & {
  readonly $transaction: <T>(
    fn: (tx: RetentionQueryClient) => Promise<T>,
    options?: typeof WRITE_TRANSACTION,
  ) => Promise<T>;
};

function buildRetentionWhere(
  cutoffIso: string,
  excludeIds: readonly string[],
): Sql {
  const clauses: Sql[] = [
    sql`status IN ('sent', 'failed')`,
    sql`created_at < ${cutoffIso}`,
    sql`updated_at < ${cutoffIso}`,
  ];
  if (excludeIds.length > 0) {
    clauses.push(sql`id NOT IN (${join(excludeIds)})`);
  }
  return sql`WHERE ${join(clauses, " AND ")}`;
}

export async function runPostgresRetention(
  prisma: RetentionPrismaClient,
  options: RetentionRunOptions,
): Promise<AdminRetentionResponse> {
  const plan = normalizeRetentionOptions(options);
  if (plan.kind === "noop") {
    return plan.result;
  }
  const { dryRun, cutoffIso, batchSize, excludeIds, excludeSet } = plan;
  const where = buildRetentionWhere(cutoffIso, excludeIds);

  if (dryRun) {
    const rows = IdRowsSchema.parse(
      await prisma.$queryRaw(sql`
        SELECT id
        FROM messages
        ${where}
        ORDER BY created_at ASC, id ASC
        LIMIT ${batchSize + 1}
      `),
    );
    return buildRetentionDryRunResult(plan, rows);
  }

  return await prisma.$transaction(async (tx) => {
    const lockedRows = LockedRetentionRowsSchema.parse(
      await tx.$queryRaw(sql`
        SELECT
          id,
          status::text AS status,
          created_at AS "createdAt",
          updated_at AS "updatedAt"
        FROM messages
        ${where}
        ORDER BY created_at ASC, id ASC
        LIMIT ${batchSize}
        FOR UPDATE SKIP LOCKED
      `),
    );

    const verifiedIds = lockedRows
      .filter((row) => isRetentionEligibleRow(row, cutoffIso, excludeSet))
      .map((row) => row.id);

    const deletedRows =
      verifiedIds.length === 0
        ? []
        : IdRowsSchema.parse(
            await tx.$queryRaw(sql`
              DELETE FROM messages
              WHERE id IN (${join(verifiedIds)})
                AND status IN ('sent', 'failed')
                AND created_at < ${cutoffIso}
                AND updated_at < ${cutoffIso}
              RETURNING id
            `),
          );

    const [remaining] = RemainingRowsSchema.parse(
      await tx.$queryRaw(sql`
        SELECT 1 AS more
        FROM messages
        ${where}
        LIMIT 1
      `),
    );

    return buildRetentionDeleteResult(
      plan,
      verifiedIds.length,
      deletedRows,
      remaining !== undefined,
    );
  }, WRITE_TRANSACTION);
}
