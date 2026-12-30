import { PrismaPg } from "@prisma/adapter-pg";
import { Prisma, PrismaClient } from "#generated/prisma/client.ts";
import type { z } from "zod";
import {
  ExperimentEventSchema,
  ExperimentRetention,
  ExperimentSchema,
  formatExperimentIdentifier,
  parseExperimentIdentifier,
  type Experiment,
  type ExperimentEvent,
} from "./contract.ts";
import {
  isDue,
  revisionConflict,
  summaryOf,
  type ExperimentState,
  type ExperimentWriteContext,
} from "./domain.ts";
import {
  checkFingerprint,
  fingerprintOf,
  nextMutation,
  requestIdOf,
  type ExperimentStore,
  type ExperimentWrite,
} from "./store.ts";

const ExperimentSnapshotSchema = ExperimentSchema.omit({
  identifier: true,
  timeline: true,
});
const ExperimentStateSchema = ExperimentSnapshotSchema.omit({ isDue: true });
type Queries = Pick<
  Prisma.TransactionClient,
  "experimentRecord" | "experimentMutation"
>;

function whereForRef(ref: string): Prisma.ExperimentRecordWhereUniqueInput {
  const parsedNumber = parseExperimentIdentifier(ref);
  return parsedNumber === null
    ? { id: ref.toLowerCase() }
    : { number: parsedNumber };
}

function asDate(value: string): Date {
  return new Date(`${value}T00:00:00.000Z`);
}

function dueOn(today: string): Prisma.ExperimentRecordWhereInput {
  return { status: "running", reviewDate: { lte: asDate(today) } };
}

function projectedState(state: ExperimentState) {
  return {
    revision: state.revision,
    owner: state.owner,
    title: state.title,
    status: state.status,
    reviewDate: state.reviewDate === null ? null : asDate(state.reviewDate),
    updatedAt: new Date(state.updatedAt),
    state,
  };
}

async function timeline(queries: Queries, id: string, revision: number) {
  const rows = await queries.experimentMutation.findMany({
    where: { experimentId: id, revision: { lte: revision } },
    orderBy: { revision: "asc" },
    select: { event: true },
  });
  return rows.map(({ event }) => ExperimentEventSchema.parse(event));
}

async function replay(
  queries: Queries,
  requestId: string,
  fingerprint: string,
): Promise<Experiment | null> {
  const receipt = await queries.experimentMutation.findUnique({
    where: { requestId },
    include: { experiment: { select: { number: true } } },
  });
  if (receipt === null) return null;
  checkFingerprint(receipt, fingerprint);
  const saved = ExperimentSnapshotSchema.parse(receipt.result);
  return {
    ...saved,
    identifier: formatExperimentIdentifier(receipt.experiment.number),
    timeline: await timeline(queries, saved.id, saved.revision),
  };
}

async function transact(
  db: PrismaClient,
  write: ExperimentWrite,
  context: ExperimentWriteContext,
): Promise<Experiment> {
  const requestId = requestIdOf(write);
  const fingerprint = fingerprintOf(write, context.actor);
  try {
    return await db.$transaction(async (tx) => {
      const receipt = await replay(tx, requestId, fingerprint);
      if (receipt !== null) return receipt;

      const row =
        "id" in write
          ? await tx.experimentRecord.findUnique({
              where: whereForRef(write.id),
            })
          : null;
      if (
        row !== null &&
        "id" in write &&
        row.revision !== write.command.input.expectedRevision
      ) {
        const settled = await replay(tx, requestId, fingerprint);
        if (settled !== null) return settled;
        throw revisionConflict();
      }
      const { state, event } = nextMutation(
        write,
        row === null ? undefined : ExperimentStateSchema.parse(row.state),
        context,
      );
      const projection = projectedState(state);
      let experimentNumber: number;
      if (row === null) {
        const created = await tx.experimentRecord.create({
          data: { id: state.id, ...projection },
          select: { number: true },
        });
        experimentNumber = created.number;
      } else {
        experimentNumber = row.number;
        const { count } = await tx.experimentRecord.updateMany({
          where: { id: row.id, revision: row.revision },
          data: projection,
        });
        if (count !== 1) {
          const settled = await replay(tx, requestId, fingerprint);
          if (settled !== null) return settled;
          throw revisionConflict();
        }
      }
      const result = { ...state, isDue: isDue(state, context.today) };
      await tx.experimentMutation.create({
        data: {
          requestId,
          fingerprint,
          experimentId: state.id,
          revision: state.revision,
          event,
          result,
        },
      });
      return {
        ...result,
        identifier: formatExperimentIdentifier(experimentNumber),
        timeline: await timeline(tx, state.id, state.revision),
      };
    });
  } catch (error) {
    // Two concurrent creates can race on the receipt before sharing a record.
    // The losing transaction rolls back its draft before reading the winner.
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      const settled = await replay(db, requestId, fingerprint);
      if (settled !== null) return settled;
    }
    throw error;
  }
}

type LockedRow = {
  id: string;
  number: number;
  status: Experiment["status"];
  updated_at: Date;
};

function retentionWhereSql(
  cutoff: Date,
  ids: readonly string[],
  numbers: readonly number[],
): Prisma.Sql {
  const idSql =
    ids.length > 0
      ? Prisma.sql`AND e."id" NOT IN (${Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`))})`
      : Prisma.empty;
  const numSql =
    numbers.length > 0
      ? Prisma.sql`AND e."number" NOT IN (${Prisma.join(numbers)})`
      : Prisma.empty;
  return Prisma.sql`
    e."status" IN ('decided'::"ExperimentStatus", 'discarded'::"ExperimentStatus")
    AND e."updated_at" < ${cutoff} ${idSql} ${numSql}
    AND NOT EXISTS (
      SELECT 1 FROM "experiment_mutations" m
      WHERE m."experiment_id" = e."id" AND (
        m."event"->>'kind' = 'link'
        OR (m."event"->>'kind' = 'evidence' AND (
          jsonb_typeof(m."event"->'link') = 'object'
          OR jsonb_typeof(m."event"->'flagChange') = 'object'
        ))
      )
    )`;
}

async function pruneExperiments(
  db: PrismaClient,
  input: z.output<typeof ExperimentRetention.input>,
  now: Date,
): Promise<z.infer<typeof ExperimentRetention.result>> {
  const cutoff = ExperimentRetention.cutoff(now, input.retentionDays);
  const excluded = ExperimentRetention.parseExcluded(input.excludeIds);
  const where = retentionWhereSql(
    cutoff,
    [...excluded.ids],
    [...excluded.numbers],
  );
  const base = {
    dryRun: input.dryRun,
    cutoff: cutoff.toISOString(),
    retentionDays: input.retentionDays,
    batchSize: input.batchSize,
  };
  if (input.dryRun) {
    const rows = await db.$queryRaw<Pick<LockedRow, "id">[]>(
      Prisma.sql`SELECT e."id" FROM "experiments" e WHERE ${where}
        ORDER BY e."updated_at" ASC, e."id" ASC LIMIT ${input.batchSize + 1}`,
    );
    const hasMore = rows.length > input.batchSize;
    const batch = hasMore ? rows.slice(0, input.batchSize) : rows;
    return {
      ...base,
      candidateCount: batch.length,
      deletedCount: 0,
      hasMore,
      sampleIds: batch
        .slice(0, ExperimentRetention.sampleLimit)
        .map((r) => r.id),
    };
  }
  return db.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<LockedRow[]>(Prisma.sql`
      SELECT e."id", e."number", e."status"::text AS "status", e."updated_at"
      FROM "experiments" e WHERE ${where}
      ORDER BY e."updated_at" ASC, e."id" ASC LIMIT ${input.batchSize}
      FOR UPDATE SKIP LOCKED`);
    const timelines = new Map<string, ExperimentEvent[]>();
    if (locked.length > 0) {
      const muts = await tx.experimentMutation.findMany({
        where: { experimentId: { in: locked.map((r) => r.id) } },
        select: { experimentId: true, event: true },
      });
      for (const m of muts) {
        const list = timelines.get(m.experimentId) ?? [];
        list.push(ExperimentEventSchema.parse(m.event));
        timelines.set(m.experimentId, list);
      }
    }
    const eligibleIds = locked
      .filter((r) =>
        ExperimentRetention.isEligible(
          {
            id: r.id,
            number: r.number,
            status: r.status,
            updatedAt: r.updated_at,
            timeline: timelines.get(r.id) ?? [],
          },
          cutoff,
          excluded,
        ),
      )
      .map((r) => r.id);
    let deletedCount = 0;
    if (eligibleIds.length > 0) {
      await tx.experimentMutation.deleteMany({
        where: { experimentId: { in: eligibleIds } },
      });
      const deleted = await tx.experimentRecord.deleteMany({
        where: { id: { in: eligibleIds } },
      });
      deletedCount = deleted.count;
    }
    const remaining = await tx.$queryRaw<Pick<LockedRow, "id">[]>(
      Prisma.sql`SELECT e."id" FROM "experiments" e WHERE ${where} LIMIT 1`,
    );
    return {
      ...base,
      candidateCount: eligibleIds.length,
      deletedCount,
      hasMore: remaining.length > 0,
      sampleIds: eligibleIds.slice(0, ExperimentRetention.sampleLimit),
    };
  });
}

export function createPostgresExperimentStore(
  connectionString: string,
): ExperimentStore {
  const db = new PrismaClient({
    adapter: new PrismaPg({ connectionString, connectionTimeoutMillis: 4000 }),
  });
  return {
    async list(query, today) {
      const view = query.view ?? "all";
      const views = {
        drafts: "draft",
        running: "running",
        decided: "decided",
        discarded: "discarded",
      } as const;
      const where: Prisma.ExperimentRecordWhereInput =
        view === "due"
          ? dueOn(today)
          : view === "all"
            ? {}
            : { status: views[view] };
      if (query.q !== undefined && query.q.length > 0) {
        const contains = query.q.replaceAll(/[\\%_]/gu, String.raw`\$&`);
        const text = { contains, mode: "insensitive" } as const;
        const id = query.q.toLowerCase();
        const exactId = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/u.test(id)
          ? [{ id }]
          : [];
        const parsedNumber = parseExperimentIdentifier(query.q);
        const exactNumber =
          parsedNumber === null ? [] : [{ number: parsedNumber }];
        where.OR = [
          { title: text },
          { owner: text },
          ...exactId,
          ...exactNumber,
        ];
      }
      const rows = await db.experimentRecord.findMany({
        where,
        orderBy: [
          view === "due" ? { reviewDate: "asc" } : { updatedAt: "desc" },
          { id: "asc" },
        ],
        select: { state: true, number: true },
      });
      return rows.map(({ state, number }) => ({
        ...summaryOf(ExperimentStateSchema.parse(state), today),
        identifier: formatExperimentIdentifier(number),
      }));
    },
    async find(id, today) {
      const row = await db.experimentRecord.findUnique({
        where: whereForRef(id),
      });
      if (row === null) return null;
      const state = ExperimentStateSchema.parse(row.state);
      return {
        ...state,
        identifier: formatExperimentIdentifier(row.number),
        isDue: isDue(state, today),
        timeline: await timeline(db, row.id, state.revision),
      };
    },
    countDue: (today) => db.experimentRecord.count({ where: dueOn(today) }),
    write: (write, context) => transact(db, write, context),
    prune: (input, now) => pruneExperiments(db, input, now),
    async ping() {
      try {
        await db.experimentRecord.findFirst({ select: { id: true } });
        return true;
      } catch {
        return false;
      }
    },
    close: () => db.$disconnect(),
  };
}
