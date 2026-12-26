import type { UpstreamItemSummary } from "./hn-upstream/types.ts";
import type {
  AccountPreferences,
  MuteFilterDto,
  MuteFilterKind,
  NoteColor,
  SavedItemDto,
  SavedKind,
  UserNoteDto,
  ViewerSessionInfo,
} from "@shepherdjerred/orange/shared/types.ts";
import { PrismaCategoryStore } from "./store-prisma-categories.ts";
import {
  getPrismaBestRanksByIds,
  latestPrismaFrontPageAt,
  listPrismaCurrentFrontPage,
  listPrismaFrontPageStories,
  listPrismaTrackedStories,
  upsertPrismaRankSnapshots,
} from "./store-prisma-chrono.ts";
import {
  fetchPrismaViewerOverlay,
  findPrismaSessionByTokenHash,
  listPrismaSessions,
  setPrismaSavedItem,
  toPrismaAccountRecord,
  toPrismaSessionRecord,
  toPrismaVisitRecord,
  updatePrismaPreferences,
  upsertPrismaAccountLogin,
  upsertPrismaStoryVisit,
} from "./store-prisma-helpers.ts";
import {
  addPrismaMuteFilter,
  deletePrismaUserNote,
  getPrismaUserNote,
  listPrismaHiddenItemIds,
  listPrismaMuteFilters,
  listPrismaSavedItems,
  listPrismaUpvotedItemIds,
  listPrismaUserNotes,
  describePrismaSavedItems,
  mergePrismaSyncedFavorites,
  mergePrismaSyncedHidden,
  mergePrismaSyncedUpvotes,
  removePrismaMuteFilter,
  setPrismaHiddenItem,
  setPrismaUpvotedItem,
  upsertPrismaUserNote,
} from "./store-prisma-personal.ts";
import type {
  AccountRecord,
  HnStore,
  SessionRecord,
  StoryRankRecord,
  StoryVisitRecord,
  UpsertStoryRankInput,
  ViewerOverlay,
} from "./store-types.ts";

export class PrismaHnStore extends PrismaCategoryStore implements HnStore {
  async ping(): Promise<boolean> {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      return true;
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    await this.prisma.$disconnect();
  }

  async findAccountById(id: string): Promise<AccountRecord | null> {
    const row = await this.prisma.account.findUnique({ where: { id } });
    return row === null ? null : toPrismaAccountRecord(row);
  }

  async findAccountByUsername(username: string): Promise<AccountRecord | null> {
    const row = await this.prisma.account.findUnique({
      where: { hnUsernameLower: username.toLowerCase() },
    });
    return row === null ? null : toPrismaAccountRecord(row);
  }

  upsertAccountLogin(input: {
    readonly hnUsername: string;
    readonly encryptedHnCookie: string;
    readonly hnKarma: number | null;
  }): Promise<AccountRecord> {
    return upsertPrismaAccountLogin(this.prisma, input);
  }

  async updateAccountCookie(
    accountId: string,
    encryptedHnCookie: string,
    valid: boolean,
  ): Promise<void> {
    await this.prisma.account.update({
      where: { id: accountId },
      data: { encryptedHnCookie, hnSessionValid: valid },
    });
  }

  async markHnSessionValid(accountId: string, valid: boolean): Promise<void> {
    await this.prisma.account.update({
      where: { id: accountId },
      data: { hnSessionValid: valid },
    });
  }

  async markHnSynced(accountId: string, karma: number | null): Promise<void> {
    await this.prisma.account.update({
      where: { id: accountId },
      data: {
        hnSyncedAt: new Date(),
        ...(karma === null ? {} : { hnKarma: karma }),
      },
    });
  }

  updatePreferences(
    accountId: string,
    patch: Partial<AccountPreferences>,
  ): Promise<AccountPreferences> {
    return updatePrismaPreferences(this.prisma, accountId, patch);
  }

  async createSession(input: {
    readonly accountId: string;
    readonly tokenHash: string;
    readonly userAgent: string | null;
    readonly expiresAt: Date;
  }): Promise<SessionRecord> {
    const row = await this.prisma.session.create({
      data: {
        accountId: input.accountId,
        tokenHash: input.tokenHash,
        userAgent: input.userAgent,
        expiresAt: input.expiresAt,
      },
    });
    return toPrismaSessionRecord(row);
  }

  findSessionByTokenHash(tokenHash: string): Promise<{
    readonly session: SessionRecord;
    readonly account: AccountRecord;
  } | null> {
    return findPrismaSessionByTokenHash(this.prisma, tokenHash);
  }

  async touchSession(sessionId: string, expiresAt: Date): Promise<void> {
    await this.prisma.session.updateMany({
      where: { id: sessionId },
      data: { lastSeenAt: new Date(), expiresAt },
    });
  }

  async deleteSession(sessionId: string): Promise<void> {
    await this.prisma.session.deleteMany({ where: { id: sessionId } });
  }

  async deleteAccountSessions(
    accountId: string,
    exceptSessionId?: string,
  ): Promise<void> {
    await this.prisma.session.deleteMany({
      where: {
        accountId,
        ...(exceptSessionId === undefined
          ? {}
          : { id: { not: exceptSessionId } }),
      },
    });
  }

  listSessions(
    accountId: string,
    currentSessionId: string,
  ): Promise<readonly ViewerSessionInfo[]> {
    return listPrismaSessions(this.prisma, accountId, currentSessionId);
  }

  async revokeSession(accountId: string, sessionId: string): Promise<boolean> {
    const result = await this.prisma.session.deleteMany({
      where: { id: sessionId, accountId },
    });
    return result.count > 0;
  }

  listUserNotes(accountId: string): Promise<readonly UserNoteDto[]> {
    return listPrismaUserNotes(this.prisma, accountId);
  }

  getUserNote(
    accountId: string,
    targetUsername: string,
  ): Promise<UserNoteDto | null> {
    return getPrismaUserNote(this.prisma, accountId, targetUsername);
  }

  upsertUserNote(
    accountId: string,
    input: {
      readonly targetUsername: string;
      readonly note: string;
      readonly tag: string | null;
      readonly color: NoteColor;
      readonly muted: boolean;
    },
  ): Promise<UserNoteDto> {
    return upsertPrismaUserNote(this.prisma, accountId, input);
  }

  deleteUserNote(accountId: string, targetUsername: string): Promise<boolean> {
    return deletePrismaUserNote(this.prisma, accountId, targetUsername);
  }

  async getStoryVisit(
    accountId: string,
    itemId: number,
  ): Promise<StoryVisitRecord | null> {
    const row = await this.prisma.storyVisit.findUnique({
      where: { accountId_itemId: { accountId, itemId } },
    });
    return row === null ? null : toPrismaVisitRecord(row);
  }

  upsertStoryVisit(
    accountId: string,
    itemId: number,
    commentCount: number,
    maxSeenCommentId: number,
  ): Promise<StoryVisitRecord> {
    return upsertPrismaStoryVisit(this.prisma, {
      accountId,
      itemId,
      commentCount,
      maxSeenCommentId,
    });
  }

  listSavedItems(
    accountId: string,
    kind?: SavedKind,
  ): Promise<readonly SavedItemDto[]> {
    return listPrismaSavedItems(this.prisma, accountId, kind);
  }

  setSavedItem(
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
    return setPrismaSavedItem(this.prisma, accountId, input);
  }

  describeSavedItems(
    accountId: string,
    summaries: readonly UpstreamItemSummary[],
  ): Promise<void> {
    return describePrismaSavedItems(this.prisma, accountId, summaries);
  }

  mergeSyncedFavorites(
    accountId: string,
    itemIds: readonly number[],
  ): Promise<void> {
    return mergePrismaSyncedFavorites(this.prisma, accountId, itemIds);
  }

  setUpvotedItem(
    accountId: string,
    itemId: number,
    upvoted: boolean,
  ): Promise<void> {
    return setPrismaUpvotedItem(this.prisma, accountId, itemId, upvoted);
  }

  mergeSyncedUpvotes(
    accountId: string,
    itemIds: readonly number[],
  ): Promise<void> {
    return mergePrismaSyncedUpvotes(this.prisma, accountId, itemIds);
  }

  listUpvotedItemIds(accountId: string): Promise<readonly number[]> {
    return listPrismaUpvotedItemIds(this.prisma, accountId);
  }

  listHiddenItemIds(accountId: string): Promise<readonly number[]> {
    return listPrismaHiddenItemIds(this.prisma, accountId);
  }

  mergeSyncedHidden(
    accountId: string,
    itemIds: readonly number[],
  ): Promise<void> {
    return mergePrismaSyncedHidden(this.prisma, accountId, itemIds);
  }

  setHiddenItem(
    accountId: string,
    itemId: number,
    hidden: boolean,
    syncedToHn: boolean,
  ): Promise<void> {
    return setPrismaHiddenItem(this.prisma, {
      accountId,
      itemId,
      hidden,
      syncedToHn,
    });
  }

  listMuteFilters(accountId: string): Promise<readonly MuteFilterDto[]> {
    return listPrismaMuteFilters(this.prisma, accountId);
  }

  addMuteFilter(
    accountId: string,
    kind: MuteFilterKind,
    pattern: string,
  ): Promise<MuteFilterDto> {
    return addPrismaMuteFilter(this.prisma, accountId, kind, pattern);
  }

  removeMuteFilter(accountId: string, filterId: string): Promise<boolean> {
    return removePrismaMuteFilter(this.prisma, accountId, filterId);
  }

  getViewerOverlay(
    accountId: string,
    itemIds: readonly number[],
    usernames: readonly string[],
  ): Promise<ViewerOverlay> {
    return fetchPrismaViewerOverlay(this.prisma, accountId, itemIds, usernames);
  }

  upsertStoryRankSnapshots(
    items: readonly UpsertStoryRankInput[],
    clearOtherCurrentRanks: boolean,
  ): Promise<number> {
    return upsertPrismaRankSnapshots(
      this.prisma,
      items,
      clearOtherCurrentRanks,
    );
  }

  listTrackedStories(limit: number): Promise<readonly StoryRankRecord[]> {
    return listPrismaTrackedStories(this.prisma, limit);
  }

  listFrontPageStories(
    from: Date,
    to: Date,
  ): Promise<readonly StoryRankRecord[]> {
    return listPrismaFrontPageStories(this.prisma, from, to);
  }

  listCurrentFrontPageStories(
    maxRank: number,
  ): Promise<readonly StoryRankRecord[]> {
    return listPrismaCurrentFrontPage(this.prisma, maxRank);
  }

  latestFrontPageAt(before: Date | null): Promise<Date | null> {
    return latestPrismaFrontPageAt(this.prisma, before);
  }

  getBestRanksByIds(
    itemIds: readonly number[],
  ): Promise<ReadonlyMap<number, number>> {
    return getPrismaBestRanksByIds(this.prisma, itemIds);
  }
}
