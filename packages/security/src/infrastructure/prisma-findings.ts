import { Prisma, type PrismaClient } from "#generated/prisma/client.ts";
import { prunePrismaRetention } from "#infrastructure/prisma-retention.ts";
import {
  FINDING_INCLUDE,
  toFindingRecord,
  toInputJsonOrDbNull,
  toLearningRecord,
  toScanRecord,
} from "#infrastructure/prisma-mapping.ts";
import {
  NotFoundError,
  type CreateScanData,
  type FindingRecord,
  type LearningRecord,
  type ListFindingsFilter,
  type ListLearningsFilter,
  type ScanRecord,
  type UpdateFindingData,
  type UpsertFindingData,
  type UpsertLearningData,
} from "#infrastructure/repository.ts";
import {
  buildNewFindingBase,
  buildNewLearningFields,
  compareFindings,
  type FindingsAndRecordsMethods,
} from "#infrastructure/repository-helpers.ts";

type Tx = Prisma.TransactionClient;

const TRANSACTION_OPTIONS = { timeout: 15_000, maxWait: 15_000 } as const;

function findingsWhere(filter: ListFindingsFilter): Prisma.FindingWhereInput {
  const search = filter.search?.trim();
  return {
    ...(filter.projectId === undefined ? {} : { projectId: filter.projectId }),
    ...(filter.submoduleId === undefined
      ? {}
      : { submoduleId: filter.submoduleId }),
    ...(filter.statuses === undefined
      ? {}
      : { status: { in: [...filter.statuses] } }),
    ...(filter.severities === undefined
      ? {}
      : { severity: { in: [...filter.severities] } }),
    ...(filter.category === undefined
      ? {}
      : { category: { equals: filter.category, mode: "insensitive" } }),
    ...(search === undefined || search === ""
      ? {}
      : {
          OR: [
            { title: { contains: search, mode: "insensitive" } },
            { category: { contains: search, mode: "insensitive" } },
            { description: { contains: search, mode: "insensitive" } },
            { cwe: { contains: search, mode: "insensitive" } },
          ],
        }),
  };
}

async function replaceFindingPoints(
  tx: Tx,
  findingId: string,
  pointIds: readonly string[],
): Promise<void> {
  await tx.findingPoint.deleteMany({ where: { findingId } });
  const uniqueIds = [...new Set(pointIds)];
  if (uniqueIds.length === 0) return;
  await tx.findingPoint.createMany({
    data: uniqueIds.map((pointId) => ({ findingId, pointId })),
    skipDuplicates: true,
  });
}

function findingUpdatePatch(
  data: UpdateFindingData,
): Prisma.FindingUncheckedUpdateInput {
  return {
    ...(data.submoduleId === undefined
      ? {}
      : { submoduleId: data.submoduleId }),
    ...(data.title === undefined ? {} : { title: data.title }),
    ...(data.severity === undefined ? {} : { severity: data.severity }),
    ...(data.category === undefined ? {} : { category: data.category }),
    ...(data.cwe === undefined ? {} : { cwe: data.cwe }),
    ...(data.impact === undefined ? {} : { impact: data.impact }),
    ...(data.description === undefined
      ? {}
      : { description: data.description }),
    ...(data.reproduction === undefined
      ? {}
      : { reproduction: data.reproduction }),
    ...(data.reproductionStatus === undefined
      ? {}
      : { reproductionStatus: data.reproductionStatus }),
    ...(data.status === undefined ? {} : { status: data.status }),
    ...(data.commit === undefined ? {} : { commit: data.commit }),
    ...(data.trackerIssueKey === undefined
      ? {}
      : { trackerIssueKey: data.trackerIssueKey }),
    ...(data.notes === undefined ? {} : { notes: data.notes }),
    updatedByActorId: data.actorId,
    updatedAt: data.now,
  };
}

function isUniqueConstraintError(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2002"
  );
}

async function upsertFindingIn(
  tx: Tx,
  data: UpsertFindingData,
): Promise<FindingRecord> {
  const existing =
    data.fingerprint !== undefined && data.fingerprint !== null
      ? await tx.finding.findUnique({
          where: {
            projectId_fingerprint: {
              projectId: data.projectId,
              fingerprint: data.fingerprint,
            },
          },
          select: { id: true },
        })
      : null;

  let findingId: string;
  if (existing === null) {
    const created = await tx.finding.create({
      data: buildNewFindingBase(data),
      select: { id: true },
    });
    findingId = created.id;
  } else {
    findingId = existing.id;
    await tx.finding.update({
      where: { id: findingId },
      data: {
        ...findingUpdatePatch(data),
        ...(data.scanId === undefined ? {} : { scanId: data.scanId }),
      },
    });
  }

  if (data.pointIds !== undefined) {
    await replaceFindingPoints(tx, findingId, data.pointIds);
  }
  const row = await tx.finding.findUniqueOrThrow({
    where: { id: findingId },
    include: FINDING_INCLUDE,
  });
  return toFindingRecord(row);
}

function learningsWhere(
  filter: ListLearningsFilter,
): Prisma.LearningWhereInput {
  const search = filter.search?.trim();
  return {
    projectId: filter.projectId,
    ...(filter.submoduleId === undefined
      ? {}
      : { submoduleId: filter.submoduleId }),
    ...(filter.tag === undefined ? {} : { tags: { has: filter.tag } }),
    ...(search === undefined || search === ""
      ? {}
      : {
          OR: [
            { title: { contains: search, mode: "insensitive" } },
            { body: { contains: search, mode: "insensitive" } },
          ],
        }),
  };
}

export function createPrismaFindingsAndRecords(
  prisma: PrismaClient,
): FindingsAndRecordsMethods {
  return {
    listFindings: async (filter) => {
      const rows = await prisma.finding.findMany({
        where: findingsWhere(filter),
        include: FINDING_INCLUDE,
      });
      const records = rows.map((row) => toFindingRecord(row));
      records.sort(compareFindings);
      const start = filter.offset ?? 0;
      return filter.limit === undefined
        ? records.slice(start)
        : records.slice(start, start + filter.limit);
    },

    countFindingsByScanIds: async (scanIds) => {
      const uniqueIds = [...new Set(scanIds)];
      const counts = new Map<string, number>();
      if (uniqueIds.length === 0) return counts;
      const groups = await prisma.finding.groupBy({
        by: ["scanId"],
        where: { scanId: { in: uniqueIds } },
        _count: { _all: true },
      });
      for (const group of groups) {
        if (group.scanId !== null) {
          counts.set(group.scanId, group._count._all);
        }
      }
      return counts;
    },

    findFindingById: async (id) => {
      const row = await prisma.finding.findUnique({
        where: { id },
        include: FINDING_INCLUDE,
      });
      return row === null ? null : toFindingRecord(row);
    },

    findFindingByNumber: async (number) => {
      const row = await prisma.finding.findUnique({
        where: { number },
        include: FINDING_INCLUDE,
      });
      return row === null ? null : toFindingRecord(row);
    },

    upsertFinding: async (data) => {
      try {
        return await prisma.$transaction(
          (tx) => upsertFindingIn(tx, data),
          TRANSACTION_OPTIONS,
        );
      } catch (error) {
        if (
          data.fingerprint !== undefined &&
          data.fingerprint !== null &&
          isUniqueConstraintError(error)
        ) {
          return prisma.$transaction(
            (tx) => upsertFindingIn(tx, data),
            TRANSACTION_OPTIONS,
          );
        }
        throw error;
      }
    },

    updateFinding: async (id, data) =>
      prisma.$transaction(async (tx) => {
        const existing = await tx.finding.findUnique({
          where: { id },
          select: { id: true },
        });
        if (existing === null)
          throw new NotFoundError(`Finding ${id} not found`);
        await tx.finding.update({
          where: { id },
          data: findingUpdatePatch(data),
        });
        if (data.pointIds !== undefined) {
          await replaceFindingPoints(tx, id, data.pointIds);
        }
        const row = await tx.finding.findUniqueOrThrow({
          where: { id },
          include: FINDING_INCLUDE,
        });
        return toFindingRecord(row);
      }, TRANSACTION_OPTIONS),

    deleteFinding: async (id) => {
      const deleted = await prisma.finding.deleteMany({ where: { id } });
      if (deleted.count === 0)
        throw new NotFoundError(`Finding ${id} not found`);
    },

    listScans: async (projectId, limit, offset): Promise<ScanRecord[]> => {
      const rows = await prisma.scan.findMany({
        where: { projectId },
        orderBy: [{ startedAt: "desc" }, { createdAt: "desc" }],
        ...(offset === undefined || offset === 0 ? {} : { skip: offset }),
        ...(limit === undefined ? {} : { take: limit }),
      });
      return rows.map((row) => toScanRecord(row));
    },

    findScanById: async (id) => {
      const row = await prisma.scan.findUnique({ where: { id } });
      return row === null ? null : toScanRecord(row);
    },

    createScan: async (data: CreateScanData) => {
      const row = await prisma.scan.create({
        data: {
          id: data.id,
          projectId: data.projectId,
          kind: data.kind,
          title: data.title,
          commit: data.commit,
          prNumber: data.prNumber,
          scope: data.scope,
          summary: data.summary,
          stats: toInputJsonOrDbNull(data.stats),
          actorId: data.actorId,
          startedAt: data.startedAt,
          finishedAt: data.finishedAt,
          createdAt: data.now,
        },
      });
      return toScanRecord(row);
    },

    deleteScan: async (id) => {
      const deleted = await prisma.scan.deleteMany({ where: { id } });
      if (deleted.count === 0) throw new NotFoundError(`Scan ${id} not found`);
    },

    listLearnings: async (filter): Promise<LearningRecord[]> => {
      const rows = await prisma.learning.findMany({
        where: learningsWhere(filter),
        orderBy: [{ updatedAt: "desc" }, { createdAt: "desc" }],
        ...(filter.offset === undefined || filter.offset === 0
          ? {}
          : { skip: filter.offset }),
        ...(filter.limit === undefined ? {} : { take: filter.limit }),
      });
      return rows.map((row) => toLearningRecord(row));
    },

    findLearningById: async (id) => {
      const row = await prisma.learning.findUnique({ where: { id } });
      return row === null ? null : toLearningRecord(row);
    },

    upsertLearning: async (data: UpsertLearningData) => {
      if (data.isUpdate) {
        const existing = await prisma.learning.findUnique({
          where: { id: data.id },
          select: { id: true },
        });
        if (existing === null)
          throw new NotFoundError(`Learning ${data.id} not found`);
        const row = await prisma.learning.update({
          where: { id: data.id },
          data: {
            ...(data.submoduleId === undefined
              ? {}
              : { submoduleId: data.submoduleId }),
            title: data.title,
            body: data.body,
            ...(data.tags === undefined ? {} : { tags: [...data.tags] }),
            actorId: data.actorId,
            updatedAt: data.now,
          },
        });
        return toLearningRecord(row);
      }
      const row = await prisma.learning.create({
        data: buildNewLearningFields(data),
      });
      return toLearningRecord(row);
    },

    deleteLearning: async (id) => {
      const deleted = await prisma.learning.deleteMany({ where: { id } });
      if (deleted.count === 0)
        throw new NotFoundError(`Learning ${id} not found`);
    },

    pruneRetention: (params) => prunePrismaRetention(prisma, params),
  };
}
