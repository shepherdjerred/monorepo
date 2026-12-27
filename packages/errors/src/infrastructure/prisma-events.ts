import type { PrismaClient } from "#generated/prisma/client.ts";
import { issueUniqueWhere } from "#infrastructure/prisma-mutations.ts";
import { getPrismaSourceMapsForRelease } from "#infrastructure/prisma-verification.ts";
import { paginateWithIdCursor } from "#infrastructure/repository-aggregates.ts";
import {
  isUuidString,
  toEventDetail,
  toEventListItem,
  toIssueListItem,
} from "#infrastructure/repository-helpers.ts";
import type { EventListOptions } from "#infrastructure/repository-types.ts";
import type { IssueDetail } from "#shared/contract.ts";
import type { EventDetail, EventListResponse } from "#shared/event-contract.ts";

export async function listPrismaEvents(
  prisma: PrismaClient,
  issueId: string,
  listOptions?: EventListOptions,
): Promise<EventListResponse | null> {
  const where = issueUniqueWhere(issueId);
  if (where === null) {
    return null;
  }
  const exists = await prisma.issue.findUnique({
    where,
    select: { id: true },
  });
  if (exists === null) {
    return null;
  }
  const limit = Math.min(200, Math.max(1, listOptions?.limit ?? 50));
  const rows = await prisma.event.findMany({
    where: { issueId: exists.id },
    orderBy: [{ timestamp: "desc" }, { id: "desc" }],
    omit: { data: true, stacktraceMd: true },
  });
  const { page, nextCursor } = paginateWithIdCursor(
    rows,
    listOptions?.cursor,
    limit,
  );
  return { items: page.map((row) => toEventListItem(row)), nextCursor };
}

export async function getPrismaEvent(
  prisma: PrismaClient,
  idOrEventId: string,
): Promise<EventDetail | null> {
  const byUuid = isUuidString(idOrEventId)
    ? await prisma.event.findUnique({
        where: { id: idOrEventId },
        include: { project: { select: { slug: true } } },
      })
    : null;
  if (byUuid !== null) {
    const sourceMaps =
      byUuid.release === null
        ? []
        : await getPrismaSourceMapsForRelease(
            prisma,
            byUuid.projectId,
            byUuid.release,
          );
    return toEventDetail(byUuid, byUuid.project, sourceMaps);
  }
  const byEventId = await prisma.event.findFirst({
    where: { eventId: idOrEventId },
    orderBy: { timestamp: "desc" },
    include: { project: { select: { slug: true } } },
  });
  if (byEventId === null) {
    return null;
  }
  const sourceMaps =
    byEventId.release === null
      ? []
      : await getPrismaSourceMapsForRelease(
          prisma,
          byEventId.projectId,
          byEventId.release,
        );
  return toEventDetail(byEventId, byEventId.project, sourceMaps);
}

export async function getPrismaIssue(
  prisma: PrismaClient,
  id: string,
): Promise<IssueDetail | null> {
  const where = issueUniqueWhere(id);
  if (where === null) {
    return null;
  }
  const issue = await prisma.issue.findUnique({
    where,
    include: {
      project: true,
      fingerprints: { orderBy: { createdAt: "asc" } },
    },
  });
  if (issue === null) {
    return null;
  }
  const latestEvent = await prisma.event.findFirst({
    where: { issueId: issue.id },
    orderBy: [{ timestamp: "desc" }, { ingestedAt: "desc" }],
  });
  const sourceMaps =
    latestEvent !== null && latestEvent.release !== null
      ? await getPrismaSourceMapsForRelease(
          prisma,
          latestEvent.projectId,
          latestEvent.release,
        )
      : [];
  return {
    ...toIssueListItem(issue, issue.project),
    fingerprints: issue.fingerprints.map((fp) => fp.fingerprint),
    latestEvent:
      latestEvent === null
        ? null
        : toEventDetail(latestEvent, issue.project, sourceMaps),
  };
}
