import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient, type Prisma } from "#generated/prisma/client.ts";
import { createPrismaFindingsAndRecords } from "#infrastructure/prisma-findings.ts";
import {
  toActorRecord,
  toInputJsonOrDbNull,
  toPointConnectionRecord,
  toProjectRecord,
  toSecurityPointRecord,
  toSubmoduleRecord,
} from "#infrastructure/prisma-mapping.ts";
import {
  NotFoundError,
  type ActorRecord,
  type ListPointsFilter,
  type SecurityPointRecord,
  type SecurityRepository,
  type UpsertPointData,
} from "#infrastructure/repository.ts";
import {
  appendStaleReason,
  buildNewPointBase,
  buildNewSubmoduleFields,
} from "#infrastructure/repository-helpers.ts";

type Tx = Prisma.TransactionClient;

const TRANSACTION_OPTIONS = { timeout: 15_000, maxWait: 15_000 } as const;

export function createSecurityDatabase(connectionString: string): PrismaClient {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
}

function pointsWhere(filter: ListPointsFilter): Prisma.SecurityPointWhereInput {
  const search = filter.search?.trim();
  return {
    projectId: filter.projectId,
    ...(filter.submoduleId === undefined
      ? {}
      : { submoduleId: filter.submoduleId }),
    ...(filter.lane === undefined ? {} : { lane: filter.lane }),
    ...(filter.status === undefined ? {} : { status: filter.status }),
    ...(search === undefined || search === ""
      ? {}
      : {
          OR: [
            { title: { contains: search, mode: "insensitive" } },
            { key: { contains: search, mode: "insensitive" } },
            { filePath: { contains: search, mode: "insensitive" } },
            { symbol: { contains: search, mode: "insensitive" } },
            { description: { contains: search, mode: "insensitive" } },
          ],
        }),
  };
}

function buildPointUpdateData(
  item: UpsertPointData,
): Prisma.SecurityPointUncheckedUpdateInput {
  const patch: Prisma.SecurityPointUncheckedUpdateInput = {
    submoduleId: item.submoduleId,
    lane: item.lane,
    title: item.title,
    filePath: item.filePath,
    updatedAt: item.now,
  };
  if (item.description !== undefined) patch.description = item.description;
  if (item.symbol !== undefined) patch.symbol = item.symbol;
  if (item.lineStart !== undefined) patch.lineStart = item.lineStart;
  if (item.lineEnd !== undefined) patch.lineEnd = item.lineEnd;
  if (item.status !== undefined) patch.status = item.status;
  if (item.verifiedCommit !== undefined)
    patch.verifiedCommit = item.verifiedCommit;
  if (item.verifiedAt !== undefined) patch.verifiedAt = item.verifiedAt;
  if (item.verifiedByActorId !== undefined)
    patch.verifiedByActorId = item.verifiedByActorId;
  if (item.notes !== undefined) patch.notes = item.notes;
  if (item.metadata !== undefined)
    patch.metadata = toInputJsonOrDbNull(item.metadata);
  return patch;
}

function buildPointCreateData(
  item: UpsertPointData,
): Prisma.SecurityPointUncheckedCreateInput {
  return {
    ...buildNewPointBase(item),
    metadata: toInputJsonOrDbNull(item.metadata ?? null),
  };
}

async function upsertSinglePoint(
  tx: Tx,
  item: UpsertPointData,
): Promise<SecurityPointRecord> {
  const row = await tx.securityPoint.upsert({
    where: {
      projectId_key: { projectId: item.projectId, key: item.key },
    },
    create: buildPointCreateData(item),
    update: buildPointUpdateData(item),
  });
  return toSecurityPointRecord(row);
}

async function pingSecurityDatabase(prisma: PrismaClient): Promise<boolean> {
  return prisma.$queryRaw`SELECT 1`.then(
    () => true,
    () => false,
  );
}

async function upsertSecurityActor(
  prisma: PrismaClient,
  input: Parameters<SecurityRepository["upsertActor"]>[0],
  now: Date,
): Promise<ActorRecord> {
  const shared = {
    kind: input.kind,
    name: input.name,
    lastSeenAt: now,
    ...(input.metadata === undefined ? {} : { metadata: input.metadata }),
  };
  const saved = await prisma.actor.upsert({
    where: { key: input.key },
    create: { ...shared, key: input.key, firstSeenAt: now },
    update: { ...shared, seenCount: { increment: 1 } },
  });
  return toActorRecord(saved);
}

async function loadSecurityActors(
  prisma: PrismaClient,
  ids: readonly string[],
): Promise<Map<string, ActorRecord>> {
  const uniqueIds = [...new Set(ids)];
  const actors = new Map<string, ActorRecord>();
  if (uniqueIds.length === 0) return actors;
  const rows = await prisma.actor.findMany({
    where: { id: { in: uniqueIds } },
  });
  for (const row of rows) {
    actors.set(row.id, toActorRecord(row));
  }
  return actors;
}

export function createPrismaSecurityRepository(
  prisma: PrismaClient,
): SecurityRepository {
  const findingsAndRecords = createPrismaFindingsAndRecords(prisma);

  return {
    ...findingsAndRecords,

    ping: () => pingSecurityDatabase(prisma),

    close: () => prisma.$disconnect(),

    upsertActor: (input, now) => upsertSecurityActor(prisma, input, now),

    actorsById: (ids) => loadSecurityActors(prisma, ids),

    listProjects: async () => {
      const rows = await prisma.project.findMany({
        orderBy: [{ name: "asc" }, { slug: "asc" }],
      });
      return rows.map((row) => toProjectRecord(row));
    },

    findProjectBySlug: async (slug) => {
      const row = await prisma.project.findUnique({ where: { slug } });
      return row === null ? null : toProjectRecord(row);
    },

    findProjectById: async (id) => {
      const row = await prisma.project.findUnique({ where: { id } });
      return row === null ? null : toProjectRecord(row);
    },

    upsertProject: async (data) => {
      const row = await prisma.project.upsert({
        where: { slug: data.slug },
        create: {
          id: data.id,
          slug: data.slug,
          name: data.name,
          repoUrl: data.repoUrl ?? null,
          defaultBranch: data.defaultBranch ?? "main",
          description: data.description ?? "",
          createdAt: data.now,
          updatedAt: data.now,
        },
        update: {
          name: data.name,
          ...(data.repoUrl === undefined ? {} : { repoUrl: data.repoUrl }),
          ...(data.defaultBranch === undefined
            ? {}
            : { defaultBranch: data.defaultBranch }),
          ...(data.description === undefined
            ? {}
            : { description: data.description }),
          updatedAt: data.now,
        },
      });
      return toProjectRecord(row);
    },

    deleteProject: async (id) => {
      const deleted = await prisma.project.deleteMany({ where: { id } });
      if (deleted.count === 0)
        throw new NotFoundError(`Project ${id} not found`);
    },

    listSubmodules: async (projectId) => {
      const rows = await prisma.submodule.findMany({
        where: { projectId },
        orderBy: [{ sortOrder: "asc" }, { slug: "asc" }],
      });
      return rows.map((row) => toSubmoduleRecord(row));
    },

    findSubmoduleBySlug: async (projectId, slug) => {
      const row = await prisma.submodule.findUnique({
        where: { projectId_slug: { projectId, slug } },
      });
      return row === null ? null : toSubmoduleRecord(row);
    },

    findSubmoduleById: async (id) => {
      const row = await prisma.submodule.findUnique({ where: { id } });
      return row === null ? null : toSubmoduleRecord(row);
    },

    upsertSubmodule: async (data) => {
      const row = await prisma.submodule.upsert({
        where: {
          projectId_slug: { projectId: data.projectId, slug: data.slug },
        },
        create: buildNewSubmoduleFields(data),
        update: {
          name: data.name,
          ...(data.description === undefined
            ? {}
            : { description: data.description }),
          ...(data.exposure === undefined ? {} : { exposure: data.exposure }),
          ...(data.pathGlobs === undefined
            ? {}
            : { pathGlobs: [...data.pathGlobs] }),
          ...(data.sortOrder === undefined
            ? {}
            : { sortOrder: data.sortOrder }),
          updatedAt: data.now,
        },
      });
      return toSubmoduleRecord(row);
    },

    deleteSubmodule: async (id) => {
      const deleted = await prisma.submodule.deleteMany({ where: { id } });
      if (deleted.count === 0)
        throw new NotFoundError(`Submodule ${id} not found`);
    },

    listPoints: async (filter) => {
      const rows = await prisma.securityPoint.findMany({
        where: pointsWhere(filter),
        orderBy: [{ filePath: "asc" }, { title: "asc" }, { key: "asc" }],
        ...(filter.limit === undefined ? {} : { take: filter.limit }),
      });
      return rows.map((row) => toSecurityPointRecord(row));
    },

    findPointById: async (id) => {
      const row = await prisma.securityPoint.findUnique({ where: { id } });
      return row === null ? null : toSecurityPointRecord(row);
    },

    findPointsByIds: async (ids) => {
      if (ids.length === 0) return [];
      const rows = await prisma.securityPoint.findMany({
        where: { id: { in: [...new Set(ids)] } },
      });
      return rows.map((row) => toSecurityPointRecord(row));
    },

    upsertPoints: async (items) =>
      prisma.$transaction(async (tx) => {
        const results: SecurityPointRecord[] = [];
        for (const item of items) {
          results.push(await upsertSinglePoint(tx, item));
        }
        return results;
      }, TRANSACTION_OPTIONS),

    markPointsStale: async (pointIds, now, reason) => {
      const uniqueIds = [...new Set(pointIds)];
      if (uniqueIds.length === 0) return [];
      return prisma.$transaction(async (tx) => {
        await tx.$queryRaw`
          SELECT id FROM security_points
          WHERE id = ANY(${uniqueIds}::uuid[])
          ORDER BY id
          FOR UPDATE
        `;
        const rows = await tx.securityPoint.findMany({
          where: { id: { in: uniqueIds } },
          select: { id: true, notes: true },
        });
        const updatedIds: string[] = [];
        for (const row of rows) {
          await tx.securityPoint.update({
            where: { id: row.id },
            data: {
              status: "stale",
              notes: appendStaleReason(row.notes, reason),
              updatedAt: now,
            },
          });
          updatedIds.push(row.id);
        }
        return updatedIds;
      }, TRANSACTION_OPTIONS);
    },

    deletePoint: async (id) => {
      const deleted = await prisma.securityPoint.deleteMany({ where: { id } });
      if (deleted.count === 0)
        throw new NotFoundError(`Security point ${id} not found`);
    },

    listConnectionsForPoint: async (pointId) => {
      const rows = await prisma.pointConnection.findMany({
        where: {
          OR: [{ fromPointId: pointId }, { toPointId: pointId }],
        },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      });
      return rows.map((row) => toPointConnectionRecord(row));
    },

    findConnectionById: async (id) => {
      const row = await prisma.pointConnection.findUnique({ where: { id } });
      return row === null ? null : toPointConnectionRecord(row);
    },

    upsertConnection: async (data) => {
      const row = await prisma.pointConnection.upsert({
        where: {
          fromPointId_toPointId_relation: {
            fromPointId: data.fromPointId,
            toPointId: data.toPointId,
            relation: data.relation,
          },
        },
        create: {
          id: data.id,
          projectId: data.projectId,
          fromPointId: data.fromPointId,
          toPointId: data.toPointId,
          relation: data.relation,
          note: data.note,
          createdAt: data.now,
        },
        update: {
          note: data.note,
        },
      });
      return toPointConnectionRecord(row);
    },

    deleteConnection: async (id) => {
      const deleted = await prisma.pointConnection.deleteMany({
        where: { id },
      });
      if (deleted.count === 0)
        throw new NotFoundError(`Point connection ${id} not found`);
    },
  };
}
