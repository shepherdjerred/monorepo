import { z } from "zod";
import { Prisma } from "#generated/prisma/client.ts";
import { CONSOLE_TELEMETRY_RETENTION_DAYS } from "#infrastructure/repository.ts";
import { DAY_MS } from "#infrastructure/time-helpers.ts";
import {
  buildRetentionResult,
  DEFAULT_EVENTS_RETENTION_DAYS,
  type RetentionPruneRequest,
  type RetentionPruneResult,
} from "#shared/retention-contract.ts";

const EventCandidateRowsSchema = z.array(
  z.object({
    id: z.string(),
    occurred_at: z.union([z.date(), z.string()]),
  }),
);

const IdRowsSchema = z.array(z.object({ id: z.string() }));

type RawQueryExecutor = {
  readonly $queryRaw: (query: Prisma.Sql) => Promise<unknown>;
};

export type RetentionPrismaClient = RawQueryExecutor & {
  readonly $transaction: <T>(
    fn: (tx: RawQueryExecutor) => Promise<T>,
  ) => Promise<T>;
};

type RetentionMeta = {
  readonly target: RetentionPruneResult["target"];
  readonly dryRun: boolean;
  readonly retentionDays: number;
  readonly cutoff: Date;
  readonly batchSize: number;
};

function resolveRetentionDays(input: RetentionPruneRequest): number {
  if (input.retentionDays !== undefined) return input.retentionDays;
  return input.target === "console_telemetry"
    ? CONSOLE_TELEMETRY_RETENTION_DAYS
    : DEFAULT_EVENTS_RETENTION_DAYS;
}

function buildEventsPredicates(
  cutoff: Date,
  input: RetentionPruneRequest,
): Prisma.Sql {
  const siteFilter =
    input.siteKey === undefined
      ? Prisma.empty
      : Prisma.sql`AND "site_key" = ${input.siteKey}`;
  const excludedSites =
    input.excludedSiteKeys.length === 0
      ? Prisma.empty
      : Prisma.sql`AND NOT ("site_key" = ANY(${input.excludedSiteKeys}::text[]))`;
  const excludedIds =
    input.excludedIds.length === 0
      ? Prisma.empty
      : Prisma.sql`AND NOT ("id" = ANY(${input.excludedIds}::uuid[]))`;
  return Prisma.sql`"occurred_at" < ${cutoff} ${siteFilter} ${excludedSites} ${excludedIds}`;
}

function buildConsoleTelemetryPredicates(
  cutoff: Date,
  input: RetentionPruneRequest,
): Prisma.Sql {
  const excludedConsoles =
    input.excludedConsoles.length === 0
      ? Prisma.empty
      : Prisma.sql`AND NOT ("console" = ANY(${input.excludedConsoles}::text[]))`;
  const excludedIds =
    input.excludedIds.length === 0
      ? Prisma.empty
      : Prisma.sql`AND NOT ("id" = ANY(${input.excludedIds}::uuid[]))`;
  return Prisma.sql`"occurred_at" < ${cutoff} ${excludedConsoles} ${excludedIds}`;
}

async function runTargetRetention<Candidate extends { readonly id: string }>(
  prisma: RetentionPrismaClient,
  meta: RetentionMeta,
  ops: {
    readonly selectCandidates: (
      exec: RawQueryExecutor,
      lock: boolean,
    ) => Promise<readonly Candidate[]>;
    readonly deleteBatch: (
      tx: RawQueryExecutor,
      batch: readonly Candidate[],
    ) => Promise<readonly { readonly id: string }[]>;
  },
): Promise<RetentionPruneResult> {
  if (meta.dryRun) {
    const candidates = await ops.selectCandidates(prisma, false);
    const hasMore = candidates.length > meta.batchSize;
    const batch = hasMore ? candidates.slice(0, meta.batchSize) : candidates;
    return buildRetentionResult({
      ...meta,
      matchedCount: batch.length,
      deletedCount: 0,
      hasMore,
      ids: batch.map((row) => row.id),
    });
  }

  return prisma.$transaction(async (tx) => {
    const locked = await ops.selectCandidates(tx, true);
    const hasMore = locked.length > meta.batchSize;
    const batch = hasMore ? locked.slice(0, meta.batchSize) : locked;

    if (batch.length === 0) {
      return buildRetentionResult({
        ...meta,
        matchedCount: 0,
        deletedCount: 0,
        hasMore: false,
        ids: [],
      });
    }

    const deleted = await ops.deleteBatch(tx, batch);
    return buildRetentionResult({
      ...meta,
      matchedCount: batch.length,
      deletedCount: deleted.length,
      hasMore,
      ids: deleted.map((row) => row.id),
    });
  });
}

export async function prismaPruneRetention(
  prisma: RetentionPrismaClient,
  input: RetentionPruneRequest,
  now = new Date(),
): Promise<RetentionPruneResult> {
  const retentionDays = resolveRetentionDays(input);
  const cutoff = new Date(now.getTime() - retentionDays * DAY_MS);
  const limitPlusOne = input.batchSize + 1;
  const meta: RetentionMeta = {
    target: input.target,
    dryRun: input.dryRun,
    retentionDays,
    cutoff,
    batchSize: input.batchSize,
  };

  if (input.target === "console_telemetry") {
    const predicates = buildConsoleTelemetryPredicates(cutoff, input);
    return runTargetRetention(prisma, meta, {
      selectCandidates: async (exec, lock) =>
        IdRowsSchema.parse(
          await exec.$queryRaw(Prisma.sql`
            SELECT "id"::text AS id
            FROM "console_telemetry"
            WHERE ${predicates}
            ORDER BY "occurred_at" ASC, "id" ASC
            LIMIT ${limitPlusOne}
            ${lock ? Prisma.sql`FOR UPDATE SKIP LOCKED` : Prisma.empty}
          `),
        ),
      deleteBatch: async (tx, batch) =>
        IdRowsSchema.parse(
          await tx.$queryRaw(Prisma.sql`
            DELETE FROM "console_telemetry"
            WHERE "id" = ANY(${batch.map((row) => row.id)}::uuid[])
            AND ${predicates}
            RETURNING "id"::text AS id
          `),
        ),
    });
  }

  const predicates = buildEventsPredicates(cutoff, input);
  return runTargetRetention(prisma, meta, {
    selectCandidates: async (exec, lock) =>
      EventCandidateRowsSchema.parse(
        await exec.$queryRaw(Prisma.sql`
          SELECT "id"::text AS id, "occurred_at" AS occurred_at
          FROM "events"
          WHERE ${predicates}
          ORDER BY "occurred_at" ASC, "id" ASC
          LIMIT ${limitPlusOne}
          ${lock ? Prisma.sql`FOR UPDATE SKIP LOCKED` : Prisma.empty}
        `),
      ),
    deleteBatch: async (tx, batch) => {
      const ids = batch.map((row) => row.id);
      const occurredAts = batch.map((row) =>
        row.occurred_at instanceof Date
          ? row.occurred_at
          : new Date(row.occurred_at),
      );
      return IdRowsSchema.parse(
        await tx.$queryRaw(Prisma.sql`
          DELETE FROM "events"
          WHERE ("id", "occurred_at") IN (
            SELECT * FROM unnest(${ids}::uuid[], ${occurredAts}::timestamptz[])
          )
          AND ${predicates}
          RETURNING "id"::text AS id
        `),
      );
    },
  });
}
