import type { UpstreamItemSummary } from "./hn-upstream/types.ts";
import type { PrismaClient } from "#generated/prisma/client.ts";
import type {
  MuteFilterDto,
  MuteFilterKind,
  NoteColor,
  SavedItemDto,
  SavedKind,
  UserNoteDto,
} from "@shepherdjerred/orange/shared/types.ts";
import {
  toPrismaMuteFilterDto,
  toPrismaNoteDto,
  toPrismaSavedDto,
} from "./store-prisma-helpers.ts";

export async function listPrismaUserNotes(
  prisma: PrismaClient,
  accountId: string,
): Promise<readonly UserNoteDto[]> {
  const rows = await prisma.userNote.findMany({
    where: { accountId },
    orderBy: [{ updatedAt: "desc" }, { targetUsername: "asc" }],
  });
  return rows.map((row) => toPrismaNoteDto(row));
}

export async function getPrismaUserNote(
  prisma: PrismaClient,
  accountId: string,
  targetUsername: string,
): Promise<UserNoteDto | null> {
  const row = await prisma.userNote.findUnique({
    where: {
      accountId_targetUsernameLower: {
        accountId,
        targetUsernameLower: targetUsername.toLowerCase(),
      },
    },
  });
  return row === null ? null : toPrismaNoteDto(row);
}

export async function upsertPrismaUserNote(
  prisma: PrismaClient,
  accountId: string,
  input: {
    readonly targetUsername: string;
    readonly note: string;
    readonly tag: string | null;
    readonly color: NoteColor;
    readonly muted: boolean;
  },
): Promise<UserNoteDto> {
  const lower = input.targetUsername.toLowerCase();
  const row = await prisma.userNote.upsert({
    where: {
      accountId_targetUsernameLower: {
        accountId,
        targetUsernameLower: lower,
      },
    },
    create: {
      accountId,
      targetUsername: input.targetUsername,
      targetUsernameLower: lower,
      note: input.note,
      tag: input.tag,
      color: input.color,
      muted: input.muted,
    },
    update: {
      targetUsername: input.targetUsername,
      note: input.note,
      tag: input.tag,
      color: input.color,
      muted: input.muted,
    },
  });
  return toPrismaNoteDto(row);
}

export async function deletePrismaUserNote(
  prisma: PrismaClient,
  accountId: string,
  targetUsername: string,
): Promise<boolean> {
  const result = await prisma.userNote.deleteMany({
    where: { accountId, targetUsernameLower: targetUsername.toLowerCase() },
  });
  return result.count > 0;
}

export async function listPrismaSavedItems(
  prisma: PrismaClient,
  accountId: string,
  kind?: SavedKind,
): Promise<readonly SavedItemDto[]> {
  const rows = await prisma.savedItem.findMany({
    where: { accountId, ...(kind === undefined ? {} : { kind }) },
    orderBy: [{ createdAt: "desc" }, { itemId: "desc" }],
  });
  return rows.map((row) => toPrismaSavedDto(row));
}

export async function describePrismaSavedItems(
  prisma: PrismaClient,
  accountId: string,
  summaries: readonly UpstreamItemSummary[],
): Promise<void> {
  await prisma.$transaction(
    summaries.map((summary) =>
      prisma.savedItem.updateMany({
        where: { accountId, itemId: summary.id, titleSnapshot: null },
        data: {
          titleSnapshot: summary.title,
          urlSnapshot: summary.url,
          authorSnapshot: summary.by,
          excerptSnapshot: summary.excerpt,
          storyId: summary.storyId,
        },
      }),
    ),
  );
}

export async function mergePrismaSyncedFavorites(
  prisma: PrismaClient,
  accountId: string,
  itemIds: readonly number[],
): Promise<void> {
  const unique = [...new Set(itemIds)];
  if (unique.length === 0) return;
  await prisma.savedItem.createMany({
    data: unique.map((itemId) => ({
      accountId,
      itemId,
      kind: "HN_FAVORITE" as const,
    })),
    skipDuplicates: true,
  });
}

export async function setPrismaUpvotedItem(
  prisma: PrismaClient,
  accountId: string,
  itemId: number,
  upvoted: boolean,
): Promise<void> {
  if (!upvoted) {
    await prisma.upvotedItem.deleteMany({
      where: { accountId, itemId },
    });
    return;
  }
  await prisma.upvotedItem.upsert({
    where: { accountId_itemId: { accountId, itemId } },
    create: { accountId, itemId },
    update: {},
  });
}

export async function mergePrismaSyncedUpvotes(
  prisma: PrismaClient,
  accountId: string,
  itemIds: readonly number[],
): Promise<void> {
  const unique = [...new Set(itemIds)];
  if (unique.length === 0) return;
  await prisma.upvotedItem.createMany({
    data: unique.map((itemId) => ({ accountId, itemId })),
    skipDuplicates: true,
  });
}

export async function listPrismaUpvotedItemIds(
  prisma: PrismaClient,
  accountId: string,
): Promise<readonly number[]> {
  const rows = await prisma.upvotedItem.findMany({
    where: { accountId },
    orderBy: [{ createdAt: "desc" }, { itemId: "desc" }],
    select: { itemId: true },
    take: 60,
  });
  return rows.map((row) => row.itemId);
}

export async function listPrismaHiddenItemIds(
  prisma: PrismaClient,
  accountId: string,
): Promise<readonly number[]> {
  const rows = await prisma.hiddenItem.findMany({
    where: { accountId },
    orderBy: [{ createdAt: "desc" }, { itemId: "desc" }],
    select: { itemId: true },
    take: 60,
  });
  return rows.map((row) => row.itemId);
}

export async function mergePrismaSyncedHidden(
  prisma: PrismaClient,
  accountId: string,
  itemIds: readonly number[],
): Promise<void> {
  const unique = [...new Set(itemIds)];
  if (unique.length === 0) return;
  await prisma.hiddenItem.createMany({
    data: unique.map((itemId) => ({
      accountId,
      itemId,
      syncedToHn: true,
    })),
    skipDuplicates: true,
  });
}

export async function setPrismaHiddenItem(
  prisma: PrismaClient,
  input: {
    readonly accountId: string;
    readonly itemId: number;
    readonly hidden: boolean;
    readonly syncedToHn: boolean;
  },
): Promise<void> {
  if (!input.hidden) {
    await prisma.hiddenItem.deleteMany({
      where: { accountId: input.accountId, itemId: input.itemId },
    });
    return;
  }
  await prisma.hiddenItem.upsert({
    where: {
      accountId_itemId: { accountId: input.accountId, itemId: input.itemId },
    },
    create: {
      accountId: input.accountId,
      itemId: input.itemId,
      syncedToHn: input.syncedToHn,
    },
    update: input.syncedToHn ? { syncedToHn: true } : {},
  });
}

export async function listPrismaMuteFilters(
  prisma: PrismaClient,
  accountId: string,
): Promise<readonly MuteFilterDto[]> {
  const rows = await prisma.muteFilter.findMany({
    where: { accountId },
    orderBy: { createdAt: "desc" },
  });
  return rows.map((row) => toPrismaMuteFilterDto(row));
}

export async function addPrismaMuteFilter(
  prisma: PrismaClient,
  accountId: string,
  kind: MuteFilterKind,
  pattern: string,
): Promise<MuteFilterDto> {
  const normalized = pattern.trim().toLowerCase();
  const row = await prisma.muteFilter.upsert({
    where: {
      accountId_kind_pattern: { accountId, kind, pattern: normalized },
    },
    create: { accountId, kind, pattern: normalized },
    update: {},
  });
  return toPrismaMuteFilterDto(row);
}

export async function removePrismaMuteFilter(
  prisma: PrismaClient,
  accountId: string,
  filterId: string,
): Promise<boolean> {
  const result = await prisma.muteFilter.deleteMany({
    where: { id: filterId, accountId },
  });
  return result.count > 0;
}
