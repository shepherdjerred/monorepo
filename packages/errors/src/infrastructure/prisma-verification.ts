import type { StoredSourceMapRef } from "#domain/source-map.ts";
import type { PrismaClient } from "#generated/prisma/client.ts";
import { findProjectRow } from "#infrastructure/prisma-mutations.ts";
import { toPrismaJsonObject } from "#infrastructure/prisma-queries.ts";
import type { ResolvedUrlConfig } from "#infrastructure/repository-helpers.ts";
import type {
  RecordCheckInInput,
  RecordSelfTestInput,
  UpsertSourceMapInput,
} from "#infrastructure/repository-types.ts";
import {
  SelfTestReceivedFieldsSchema,
  type AdminCheckInInput,
  type CheckInItem,
  type CheckInListQuery,
  type CheckInListResponse,
  type SelfTestListQuery,
  type SelfTestListResponse,
  type SelfTestVerificationItem,
  type SourceMapListQuery,
  type SourceMapListResponse,
  type SourceMapSummary,
} from "#shared/verification-contract.ts";

export async function recordPrismaCheckIn(
  prisma: PrismaClient,
  urls: ResolvedUrlConfig,
  input: RecordCheckInInput,
): Promise<CheckInItem | null> {
  const project = await prisma.project.findUnique({
    where: { id: input.projectId },
    select: { id: true, slug: true },
  });
  if (project === null) {
    return null;
  }
  const checkedInAt = input.checkedInAt ?? urls.now();
  const row = await prisma.checkIn.upsert({
    where: {
      projectId_component_release_environment: {
        projectId: project.id,
        component: input.component,
        release: input.release,
        environment: input.environment,
      },
    },
    create: {
      projectId: project.id,
      component: input.component,
      release: input.release,
      environment: input.environment,
      checkedInAt,
    },
    update: { checkedInAt },
  });
  return {
    id: row.id,
    projectId: row.projectId,
    projectSlug: project.slug,
    component: row.component,
    release: row.release,
    environment: row.environment,
    checkedInAt: row.checkedInAt.toISOString(),
  };
}

export async function recordPrismaCheckInByProjectRef(
  prisma: PrismaClient,
  urls: ResolvedUrlConfig,
  input: AdminCheckInInput,
): Promise<CheckInItem | null> {
  const project = await findProjectRow(prisma, input.project);
  if (project === null) {
    return null;
  }
  return recordPrismaCheckIn(prisma, urls, {
    projectId: project.id,
    component: input.component,
    release: input.release,
    environment: input.environment,
    checkedInAt:
      input.checkedInAt === undefined ? undefined : new Date(input.checkedInAt),
  });
}

async function buildVerificationWhere(
  prisma: PrismaClient,
  query: CheckInListQuery,
): Promise<
  | { readonly found: false }
  | {
      readonly found: true;
      readonly where: {
        projectId?: number;
        component?: string;
        release?: string;
        environment?: string;
      };
    }
> {
  let projectId: number | undefined;
  if (query.project !== undefined) {
    const project = await findProjectRow(prisma, query.project);
    if (project === null) {
      return { found: false };
    }
    projectId = project.id;
  }
  return {
    found: true,
    where: {
      ...(projectId === undefined ? {} : { projectId }),
      ...(query.component === undefined ? {} : { component: query.component }),
      ...(query.release === undefined ? {} : { release: query.release }),
      ...(query.environment === undefined
        ? {}
        : { environment: query.environment }),
    },
  };
}

export async function listPrismaCheckIns(
  prisma: PrismaClient,
  query: CheckInListQuery,
): Promise<CheckInListResponse> {
  const filter = await buildVerificationWhere(prisma, query);
  if (!filter.found) {
    return { items: [] };
  }
  const rows = await prisma.checkIn.findMany({
    where: filter.where,
    include: { project: { select: { slug: true } } },
    orderBy: [{ checkedInAt: "desc" }, { id: "desc" }],
  });
  return {
    items: rows.map((row) => ({
      id: row.id,
      projectId: row.projectId,
      projectSlug: row.project.slug,
      component: row.component,
      release: row.release,
      environment: row.environment,
      checkedInAt: row.checkedInAt.toISOString(),
    })),
  };
}

export async function recordPrismaSelfTest(
  prisma: PrismaClient,
  urls: ResolvedUrlConfig,
  input: RecordSelfTestInput,
): Promise<SelfTestVerificationItem | null> {
  const project = await prisma.project.findUnique({
    where: { id: input.projectId },
    select: { id: true, slug: true },
  });
  if (project === null) {
    return null;
  }
  const verifiedAt = input.verifiedAt ?? urls.now();
  const row = await prisma.selfTestVerification.upsert({
    where: {
      projectId_component_release_environment: {
        projectId: project.id,
        component: input.component,
        release: input.release,
        environment: input.environment,
      },
    },
    create: {
      projectId: project.id,
      eventId: input.eventId,
      component: input.component,
      release: input.release,
      environment: input.environment,
      receivedFields: toPrismaJsonObject(input.receivedFields),
      verifiedAt,
    },
    update: {
      eventId: input.eventId,
      receivedFields: toPrismaJsonObject(input.receivedFields),
      verifiedAt,
    },
  });
  return {
    id: row.id,
    projectId: row.projectId,
    projectSlug: project.slug,
    eventId: row.eventId,
    component: row.component,
    release: row.release,
    environment: row.environment,
    receivedFields: SelfTestReceivedFieldsSchema.parse(row.receivedFields),
    verifiedAt: row.verifiedAt.toISOString(),
  };
}

export async function listPrismaSelfTests(
  prisma: PrismaClient,
  query: SelfTestListQuery,
): Promise<SelfTestListResponse> {
  const filter = await buildVerificationWhere(prisma, query);
  if (!filter.found) {
    return { items: [] };
  }
  const rows = await prisma.selfTestVerification.findMany({
    where: filter.where,
    include: { project: { select: { slug: true } } },
    orderBy: [{ verifiedAt: "desc" }, { id: "desc" }],
  });
  return {
    items: rows.map((row) => ({
      id: row.id,
      projectId: row.projectId,
      projectSlug: row.project.slug,
      eventId: row.eventId,
      component: row.component,
      release: row.release,
      environment: row.environment,
      receivedFields: SelfTestReceivedFieldsSchema.parse(row.receivedFields),
      verifiedAt: row.verifiedAt.toISOString(),
    })),
  };
}

export async function upsertPrismaSourceMap(
  prisma: PrismaClient,
  input: UpsertSourceMapInput,
): Promise<SourceMapSummary | null> {
  const project = await findProjectRow(prisma, input.project);
  if (project === null) {
    return null;
  }
  const row = await prisma.sourceMap.upsert({
    where: {
      projectId_release_fileUrl: {
        projectId: project.id,
        release: input.release,
        fileUrl: input.fileUrl,
      },
    },
    create: {
      projectId: project.id,
      release: input.release,
      fileUrl: input.fileUrl,
      mapJson: input.mapJson,
      sizeBytes: input.sizeBytes,
    },
    update: {
      mapJson: input.mapJson,
      sizeBytes: input.sizeBytes,
    },
  });
  return {
    id: row.id,
    projectId: row.projectId,
    projectSlug: project.slug,
    release: row.release,
    fileUrl: row.fileUrl,
    sizeBytes: row.sizeBytes,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function listPrismaSourceMaps(
  prisma: PrismaClient,
  query: SourceMapListQuery,
): Promise<SourceMapListResponse> {
  let projectId: number | undefined;
  if (query.project !== undefined) {
    const project = await findProjectRow(prisma, query.project);
    if (project === null) {
      return { items: [] };
    }
    projectId = project.id;
  }
  const rows = await prisma.sourceMap.findMany({
    where: {
      ...(projectId === undefined ? {} : { projectId }),
      ...(query.release === undefined ? {} : { release: query.release }),
    },
    select: {
      id: true,
      projectId: true,
      release: true,
      fileUrl: true,
      sizeBytes: true,
      updatedAt: true,
      project: { select: { slug: true } },
    },
    orderBy: [{ updatedAt: "desc" }, { fileUrl: "asc" }],
  });
  return {
    items: rows.map((row) => ({
      id: row.id,
      projectId: row.projectId,
      projectSlug: row.project.slug,
      release: row.release,
      fileUrl: row.fileUrl,
      sizeBytes: row.sizeBytes,
      updatedAt: row.updatedAt.toISOString(),
    })),
  };
}

export async function getPrismaSourceMapsForRelease(
  prisma: PrismaClient,
  projectId: number,
  release: string,
): Promise<StoredSourceMapRef[]> {
  return prisma.sourceMap.findMany({
    where: { projectId, release },
    select: { fileUrl: true, mapJson: true },
  });
}

export function createPrismaVerificationRepository(
  prisma: PrismaClient,
  urls: ResolvedUrlConfig,
) {
  return {
    recordCheckIn: (input: RecordCheckInInput) =>
      recordPrismaCheckIn(prisma, urls, input),
    recordCheckInByProjectRef: (input: AdminCheckInInput) =>
      recordPrismaCheckInByProjectRef(prisma, urls, input),
    listCheckIns: (query: CheckInListQuery) =>
      listPrismaCheckIns(prisma, query),
    recordSelfTest: (input: RecordSelfTestInput) =>
      recordPrismaSelfTest(prisma, urls, input),
    listSelfTests: (query: SelfTestListQuery) =>
      listPrismaSelfTests(prisma, query),
    upsertSourceMap: (input: UpsertSourceMapInput) =>
      upsertPrismaSourceMap(prisma, input),
    listSourceMaps: (query: SourceMapListQuery) =>
      listPrismaSourceMaps(prisma, query),
    getSourceMapsForRelease: (projectId: number, release: string) =>
      getPrismaSourceMapsForRelease(prisma, projectId, release),
  };
}
