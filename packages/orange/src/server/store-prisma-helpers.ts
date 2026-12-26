import type {
  Account as PrismaAccount,
  MuteFilter as PrismaMuteFilter,
  PrismaClient,
  SavedItem as PrismaSavedItem,
  Session as PrismaSession,
  StoryVisit as PrismaStoryVisit,
  UserNote as PrismaUserNote,
} from "#generated/prisma/client.ts";
import {
  AccountPreferencesSchema,
  type AccountPreferences,
  type MuteFilterDto,
  type SavedItemDto,
  type SavedKind,
  type UserNoteDto,
  type ViewerSessionInfo,
} from "@shepherdjerred/orange/shared/types.ts";
import type {
  AccountRecord,
  SessionRecord,
  StoryVisitRecord,
  ViewerOverlay,
} from "./store-types.ts";

export function toPrismaAccountRecord(row: PrismaAccount): AccountRecord {
  return {
    id: row.id,
    hnUsername: row.hnUsername,
    hnUsernameLower: row.hnUsernameLower,
    encryptedHnCookie: row.encryptedHnCookie,
    hnSessionValid: row.hnSessionValid,
    hnKarma: row.hnKarma,
    hnSyncedAt: row.hnSyncedAt,
    preferences: AccountPreferencesSchema.parse(row.preferences ?? {}),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function toPrismaSessionRecord(row: PrismaSession): SessionRecord {
  return {
    id: row.id,
    accountId: row.accountId,
    tokenHash: row.tokenHash,
    userAgent: row.userAgent,
    expiresAt: row.expiresAt,
    lastSeenAt: row.lastSeenAt,
    createdAt: row.createdAt,
  };
}

export function toPrismaNoteDto(row: PrismaUserNote): UserNoteDto {
  return {
    id: row.id,
    targetUsername: row.targetUsername,
    note: row.note,
    tag: row.tag,
    color: row.color,
    muted: row.muted,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toPrismaVisitRecord(row: PrismaStoryVisit): StoryVisitRecord {
  return {
    accountId: row.accountId,
    itemId: row.itemId,
    lastVisitedAt: row.lastVisitedAt,
    lastCommentCount: row.lastCommentCount,
    maxSeenCommentId: row.maxSeenCommentId,
    visitedCount: row.visitedCount,
  };
}

export function toPrismaSavedDto(row: PrismaSavedItem): SavedItemDto {
  return {
    itemId: row.itemId,
    kind: row.kind,
    titleSnapshot: row.titleSnapshot,
    urlSnapshot: row.urlSnapshot,
    authorSnapshot: row.authorSnapshot,
    excerptSnapshot: row.excerptSnapshot,
    storyId: row.storyId,
    createdAt: row.createdAt.toISOString(),
  };
}

export function toPrismaMuteFilterDto(row: PrismaMuteFilter): MuteFilterDto {
  return {
    id: row.id,
    kind: row.kind,
    pattern: row.pattern,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function upsertPrismaAccountLogin(
  prisma: PrismaClient,
  input: {
    readonly hnUsername: string;
    readonly encryptedHnCookie: string;
    readonly hnKarma: number | null;
  },
): Promise<AccountRecord> {
  const lower = input.hnUsername.toLowerCase();
  const row = await prisma.account.upsert({
    where: { hnUsernameLower: lower },
    create: {
      hnUsername: input.hnUsername,
      hnUsernameLower: lower,
      encryptedHnCookie: input.encryptedHnCookie,
      hnSessionValid: true,
      hnKarma: input.hnKarma,
    },
    update: {
      hnUsername: input.hnUsername,
      encryptedHnCookie: input.encryptedHnCookie,
      hnSessionValid: true,
      ...(input.hnKarma === null ? {} : { hnKarma: input.hnKarma }),
    },
  });
  return toPrismaAccountRecord(row);
}

export async function updatePrismaPreferences(
  prisma: PrismaClient,
  accountId: string,
  patch: Partial<AccountPreferences>,
): Promise<AccountPreferences> {
  return prisma.$transaction(async (tx) => {
    const existing = await tx.account.findUniqueOrThrow({
      where: { id: accountId },
    });
    const current = AccountPreferencesSchema.parse(existing.preferences ?? {});
    const merged: AccountPreferences = { ...current, ...patch };
    await tx.account.update({
      where: { id: accountId },
      data: { preferences: merged },
    });
    return merged;
  });
}

export async function findPrismaSessionByTokenHash(
  prisma: PrismaClient,
  tokenHash: string,
): Promise<{
  readonly session: SessionRecord;
  readonly account: AccountRecord;
} | null> {
  const row = await prisma.session.findUnique({
    where: { tokenHash },
    include: { account: true },
  });
  if (row === null) return null;
  if (row.expiresAt.getTime() <= Date.now()) {
    await prisma.session.deleteMany({ where: { id: row.id } });
    return null;
  }
  return {
    session: toPrismaSessionRecord(row),
    account: toPrismaAccountRecord(row.account),
  };
}

export async function listPrismaSessions(
  prisma: PrismaClient,
  accountId: string,
  currentSessionId: string,
): Promise<readonly ViewerSessionInfo[]> {
  const rows = await prisma.session.findMany({
    where: { accountId, expiresAt: { gt: new Date() } },
    orderBy: { lastSeenAt: "desc" },
  });
  return rows.map((row) => ({
    id: row.id,
    userAgent: row.userAgent,
    createdAt: row.createdAt.toISOString(),
    lastSeenAt: row.lastSeenAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    current: row.id === currentSessionId,
  }));
}

export async function upsertPrismaStoryVisit(
  prisma: PrismaClient,
  input: {
    readonly accountId: string;
    readonly itemId: number;
    readonly commentCount: number;
    readonly maxSeenCommentId: number;
  },
): Promise<StoryVisitRecord> {
  const row = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`
      INSERT INTO "hn_story_visits" (
        "account_id", "item_id", "last_visited_at",
        "last_comment_count", "max_seen_comment_id", "visited_count"
      ) VALUES (
        ${input.accountId}, ${input.itemId}, NOW(),
        ${input.commentCount}, ${input.maxSeenCommentId}, 1
      )
      ON CONFLICT ("account_id", "item_id") DO UPDATE SET
        "last_visited_at" = NOW(),
        "last_comment_count" = EXCLUDED."last_comment_count",
        "max_seen_comment_id" = GREATEST(
          "hn_story_visits"."max_seen_comment_id",
          EXCLUDED."max_seen_comment_id"
        ),
        "visited_count" = "hn_story_visits"."visited_count" + 1
    `;
    return tx.storyVisit.findUniqueOrThrow({
      where: {
        accountId_itemId: { accountId: input.accountId, itemId: input.itemId },
      },
    });
  });
  return toPrismaVisitRecord(row);
}

export async function setPrismaSavedItem(
  prisma: PrismaClient,
  accountId: string,
  input: {
    readonly itemId: number;
    readonly kind: SavedKind;
    readonly saved: boolean;
    readonly titleSnapshot?: string | null;
    readonly urlSnapshot?: string | null;
    readonly authorSnapshot?: string | null;
    readonly storyId?: number | null;
  },
): Promise<void> {
  if (!input.saved) {
    await prisma.savedItem.deleteMany({
      where: { accountId, itemId: input.itemId, kind: input.kind },
    });
    return;
  }
  const update: {
    titleSnapshot?: string | null;
    urlSnapshot?: string | null;
    authorSnapshot?: string | null;
    storyId?: number | null;
  } = {};
  if (input.titleSnapshot !== undefined) {
    update.titleSnapshot = input.titleSnapshot;
  }
  if (input.urlSnapshot !== undefined) update.urlSnapshot = input.urlSnapshot;
  if (input.authorSnapshot !== undefined) {
    update.authorSnapshot = input.authorSnapshot;
  }
  if (input.storyId !== undefined) update.storyId = input.storyId;

  await prisma.savedItem.upsert({
    where: {
      accountId_itemId_kind: {
        accountId,
        itemId: input.itemId,
        kind: input.kind,
      },
    },
    create: {
      accountId,
      itemId: input.itemId,
      kind: input.kind,
      titleSnapshot: input.titleSnapshot ?? null,
      urlSnapshot: input.urlSnapshot ?? null,
      authorSnapshot: input.authorSnapshot ?? null,
      storyId: input.storyId ?? null,
    },
    update,
  });
}

export async function fetchPrismaViewerOverlay(
  prisma: PrismaClient,
  accountId: string,
  itemIds: readonly number[],
  usernames: readonly string[],
): Promise<ViewerOverlay> {
  const uniqueIds = [...new Set(itemIds)];
  const uniqueLowerUsers = [
    ...new Set(usernames.map((name) => name.toLowerCase())),
  ];

  const [noteRows, visitRows, upvotedRows, savedRows, hiddenRows, filterRows] =
    await Promise.all([
      uniqueLowerUsers.length === 0
        ? Promise.resolve([])
        : prisma.userNote.findMany({
            where: {
              accountId,
              targetUsernameLower: { in: uniqueLowerUsers },
            },
          }),
      uniqueIds.length === 0
        ? Promise.resolve([])
        : prisma.storyVisit.findMany({
            where: { accountId, itemId: { in: uniqueIds } },
          }),
      uniqueIds.length === 0
        ? Promise.resolve([])
        : prisma.upvotedItem.findMany({
            where: { accountId, itemId: { in: uniqueIds } },
            select: { itemId: true },
          }),
      uniqueIds.length === 0
        ? Promise.resolve([])
        : prisma.savedItem.findMany({
            where: { accountId, itemId: { in: uniqueIds } },
            select: { itemId: true, kind: true },
          }),
      uniqueIds.length === 0
        ? Promise.resolve([])
        : prisma.hiddenItem.findMany({
            where: { accountId, itemId: { in: uniqueIds } },
            select: { itemId: true },
          }),
      prisma.muteFilter.findMany({
        where: { accountId },
        orderBy: { createdAt: "desc" },
      }),
    ]);

  const notesByUsernameLower = new Map<string, UserNoteDto>();
  for (const row of noteRows) {
    notesByUsernameLower.set(row.targetUsernameLower, toPrismaNoteDto(row));
  }

  const visitsByItemId = new Map<number, StoryVisitRecord>();
  for (const row of visitRows) {
    visitsByItemId.set(row.itemId, toPrismaVisitRecord(row));
  }

  const bookmarkedIds = new Set<number>();
  const favoritedIds = new Set<number>();
  for (const row of savedRows) {
    if (row.kind === "BOOKMARK") bookmarkedIds.add(row.itemId);
    if (row.kind === "HN_FAVORITE") favoritedIds.add(row.itemId);
  }

  return {
    notesByUsernameLower,
    visitsByItemId,
    upvotedIds: new Set(upvotedRows.map((row) => row.itemId)),
    bookmarkedIds,
    favoritedIds,
    hiddenIds: new Set(hiddenRows.map((row) => row.itemId)),
    muteFilters: filterRows.map((row) => toPrismaMuteFilterDto(row)),
  };
}
