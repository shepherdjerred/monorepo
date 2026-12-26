import type { PrismaClient } from "#generated/prisma/client.ts";
import { issueUniqueWhere } from "#infrastructure/prisma-mutations.ts";
import { paginateWithIdCursor } from "#infrastructure/repository-aggregates.ts";
import {
  isUuidString,
  toEventDetail,
  toEventListItem,
} from "#infrastructure/repository-helpers.ts";
import type { EventListOptions } from "#infrastructure/repository-types.ts";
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
    return toEventDetail(byUuid, byUuid.project);
  }
  const byEventId = await prisma.event.findFirst({
    where: { eventId: idOrEventId },
    orderBy: { timestamp: "desc" },
    include: { project: { select: { slug: true } } },
  });
  return byEventId === null
    ? null
    : toEventDetail(byEventId, byEventId.project);
}
