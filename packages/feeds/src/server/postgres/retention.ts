import { empty, sql, toNumber, type Sql } from "./sql.ts";

const RETENTION_SAMPLE_IDS_LIMIT = 20;
const SECONDS_PER_DAY = 86_400;

export type RetentionQueryDb = {
  readonly $queryRaw: (
    query: TemplateStringsArray | Sql,
    ...values: unknown[]
  ) => Promise<readonly { readonly id: bigint }[]>;
};

type RetentionParams = {
  readonly dryRun: boolean;
  readonly retentionDays: number;
  readonly batchSize: number;
  readonly keepLatestPerFeed: number;
  readonly excludeIds: readonly number[];
  readonly nowSeconds: number;
};

type RetentionOutcome = {
  readonly dryRun: boolean;
  readonly retentionDays: number;
  readonly cutoffPublishedAt: number;
  readonly batchSize: number;
  readonly keepLatestPerFeed: number;
  readonly matchedCount: number;
  readonly deletedCount: number;
  readonly hasMore: boolean;
  readonly sampleIds: number[];
};

function retentionEligibilityPredicate(options: {
  readonly cutoffPublishedAt: number;
  readonly keepLatestPerFeed: number;
  readonly excludeIds: readonly number[];
}): Sql {
  const excludeClause =
    options.excludeIds.length > 0
      ? sql` AND NOT (e.id = ANY(${options.excludeIds.map(BigInt)}::bigint[]))`
      : empty;
  const keepOffset = Math.max(0, options.keepLatestPerFeed - 1);
  return sql`
    e.is_read = TRUE
    AND e.is_starred = FALSE
    AND e.published_at < ${BigInt(options.cutoffPublishedAt)}${excludeClause}
    AND EXISTS (
      SELECT 1
      FROM entries newer
      WHERE newer.feed_id = e.feed_id
        AND (
          newer.published_at > e.published_at
          OR (newer.published_at = e.published_at AND newer.id > e.id)
        )
      OFFSET ${keepOffset}
      LIMIT 1
    )`;
}

/**
 * Evaluates or executes bounded, dry-run-first retention for old read,
 * unstarred entries while protecting unread, starred, explicitly excluded,
 * and the latest `keepLatestPerFeed` entries of every feed.
 *
 * When `dryRun` is false, locks a bounded batch with `FOR UPDATE OF e SKIP LOCKED`
 * inside a transaction and re-verifies every eligibility predicate under the
 * lock before deleting.
 */
export async function runEntryRetention(
  inTransaction: <T>(work: (tx: RetentionQueryDb) => Promise<T>) => Promise<T>,
  db: RetentionQueryDb,
  input: RetentionParams,
): Promise<RetentionOutcome> {
  const cutoffPublishedAt = Math.max(
    0,
    input.nowSeconds - input.retentionDays * SECONDS_PER_DAY,
  );
  const eligibility = retentionEligibilityPredicate({
    cutoffPublishedAt,
    keepLatestPerFeed: input.keepLatestPerFeed,
    excludeIds: input.excludeIds,
  });

  if (input.dryRun) {
    const rows = await db.$queryRaw`
      SELECT e.id
      FROM entries e
      WHERE ${eligibility}
      ORDER BY e.published_at ASC, e.id ASC
      LIMIT ${input.batchSize + 1}`;
    const hasMore = rows.length > input.batchSize;
    const matched = rows
      .slice(0, input.batchSize)
      .map((row) => toNumber(row.id));
    return {
      dryRun: true,
      retentionDays: input.retentionDays,
      cutoffPublishedAt,
      batchSize: input.batchSize,
      keepLatestPerFeed: input.keepLatestPerFeed,
      matchedCount: matched.length,
      deletedCount: 0,
      hasMore,
      sampleIds: matched.slice(0, RETENTION_SAMPLE_IDS_LIMIT),
    };
  }

  return await inTransaction(async (tx) => {
    const locked = await tx.$queryRaw`
      SELECT e.id
      FROM entries e
      WHERE ${eligibility}
      ORDER BY e.published_at ASC, e.id ASC
      LIMIT ${input.batchSize + 1}
      FOR UPDATE OF e SKIP LOCKED`;
    const hasMore = locked.length > input.batchSize;
    const candidateIds = locked.slice(0, input.batchSize).map((row) => row.id);
    if (candidateIds.length === 0) {
      return {
        dryRun: false,
        retentionDays: input.retentionDays,
        cutoffPublishedAt,
        batchSize: input.batchSize,
        keepLatestPerFeed: input.keepLatestPerFeed,
        matchedCount: 0,
        deletedCount: 0,
        hasMore: false,
        sampleIds: [],
      };
    }
    const deleted = await tx.$queryRaw`
      DELETE FROM entries e
      WHERE e.id = ANY(${candidateIds}::bigint[])
        AND ${eligibility}
      RETURNING e.id`;
    const deletedIds = deleted.map((row) => toNumber(row.id));
    return {
      dryRun: false,
      retentionDays: input.retentionDays,
      cutoffPublishedAt,
      batchSize: input.batchSize,
      keepLatestPerFeed: input.keepLatestPerFeed,
      matchedCount: candidateIds.length,
      deletedCount: deletedIds.length,
      hasMore,
      sampleIds: deletedIds.slice(0, RETENTION_SAMPLE_IDS_LIMIT),
    };
  });
}
