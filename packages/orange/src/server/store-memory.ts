import type {
  AccountPreferences,
  ChronoFilter,
  MuteFilterDto,
  MuteFilterKind,
  NoteColor,
  SavedItemDto,
  SavedKind,
  UserNoteDto,
  ViewerSessionInfo,
} from "@shepherdjerred/orange/shared/types.ts";
import {
  getMemoryBestRanksByIds,
  queryMemoryChronoStories,
  upsertMemoryRankSnapshots,
} from "./store-memory-chrono.ts";
import {
  createMemorySession,
  createMemoryStoreState,
  deleteMemoryAccountSessions,
  deleteMemorySession,
  findMemorySessionByTokenHash,
  listMemoryActiveSessions,
  revokeMemorySession,
  toMemoryNoteDto,
  touchMemorySession,
  updateMemoryAccount,
  updateMemoryPreferences,
  upsertMemoryAccountLogin,
  type MemoryStoreState,
} from "./store-memory-helpers.ts";
import {
  addMemoryMuteFilter,
  collectMemoryViewerOverlay,
  listMemoryMuteFilters,
  listMemorySavedItems,
  listMemoryUserNotes,
  mergeMemorySyncedFavorites,
  mergeMemorySyncedUpvotes,
  removeMemoryMuteFilter,
  setMemoryHiddenItem,
  setMemorySavedItem,
  setMemoryUpvotedItem,
  upsertMemoryStoryVisit,
  upsertMemoryUserNote,
} from "./store-memory-personal.ts";
import type {
  AccountRecord,
  HnStore,
  SessionRecord,
  StoryRankRecord,
  StoryVisitRecord,
  UpsertStoryRankInput,
  ViewerOverlay,
} from "./store-types.ts";

export class MemoryHnStore implements HnStore {
  private readonly state: MemoryStoreState = createMemoryStoreState();

  ping(): Promise<boolean> {
    return Promise.resolve(true);
  }

  close(): Promise<void> {
    return Promise.resolve();
  }

  findAccountById(id: string): Promise<AccountRecord | null> {
    return Promise.resolve(this.state.accountsById.get(id) ?? null);
  }

  findAccountByUsername(username: string): Promise<AccountRecord | null> {
    const id = this.state.accountIdByLower.get(username.toLowerCase());
    return Promise.resolve(
      id === undefined ? null : (this.state.accountsById.get(id) ?? null),
    );
  }

  upsertAccountLogin(input: {
    readonly hnUsername: string;
    readonly encryptedHnCookie: string;
    readonly hnKarma: number | null;
  }): Promise<AccountRecord> {
    return Promise.resolve(upsertMemoryAccountLogin(this.state, input));
  }

  updateAccountCookie(
    accountId: string,
    encryptedHnCookie: string,
    valid: boolean,
  ): Promise<void> {
    updateMemoryAccount(this.state, accountId, (existing, now) => ({
      ...existing,
      encryptedHnCookie,
      hnSessionValid: valid,
      updatedAt: now,
    }));
    return Promise.resolve();
  }

  markHnSessionValid(accountId: string, valid: boolean): Promise<void> {
    updateMemoryAccount(this.state, accountId, (existing, now) => ({
      ...existing,
      hnSessionValid: valid,
      updatedAt: now,
    }));
    return Promise.resolve();
  }

  markHnSynced(accountId: string, karma: number | null): Promise<void> {
    updateMemoryAccount(this.state, accountId, (existing, now) => ({
      ...existing,
      hnKarma: karma ?? existing.hnKarma,
      hnSyncedAt: now,
      updatedAt: now,
    }));
    return Promise.resolve();
  }

  updatePreferences(
    accountId: string,
    patch: Partial<AccountPreferences>,
  ): Promise<AccountPreferences> {
    try {
      return Promise.resolve(
        updateMemoryPreferences(this.state, accountId, patch),
      );
    } catch (error) {
      return Promise.reject(
        error instanceof Error ? error : new Error(String(error)),
      );
    }
  }

  createSession(input: {
    readonly accountId: string;
    readonly tokenHash: string;
    readonly userAgent: string | null;
    readonly expiresAt: Date;
  }): Promise<SessionRecord> {
    return Promise.resolve(createMemorySession(this.state, input));
  }

  findSessionByTokenHash(tokenHash: string): Promise<{
    readonly session: SessionRecord;
    readonly account: AccountRecord;
  } | null> {
    return Promise.resolve(findMemorySessionByTokenHash(this.state, tokenHash));
  }

  touchSession(sessionId: string, expiresAt: Date): Promise<void> {
    touchMemorySession(this.state, sessionId, expiresAt);
    return Promise.resolve();
  }

  deleteSession(sessionId: string): Promise<void> {
    deleteMemorySession(this.state, sessionId);
    return Promise.resolve();
  }

  deleteAccountSessions(
    accountId: string,
    exceptSessionId?: string,
  ): Promise<void> {
    deleteMemoryAccountSessions(this.state, accountId, exceptSessionId);
    return Promise.resolve();
  }

  listSessions(
    accountId: string,
    currentSessionId: string,
  ): Promise<readonly ViewerSessionInfo[]> {
    return Promise.resolve(
      listMemoryActiveSessions(
        this.state.sessionsById,
        accountId,
        currentSessionId,
      ),
    );
  }

  revokeSession(accountId: string, sessionId: string): Promise<boolean> {
    return Promise.resolve(
      revokeMemorySession(this.state, accountId, sessionId),
    );
  }

  listUserNotes(accountId: string): Promise<readonly UserNoteDto[]> {
    return Promise.resolve(listMemoryUserNotes(this.state.notes, accountId));
  }

  getUserNote(
    accountId: string,
    targetUsername: string,
  ): Promise<UserNoteDto | null> {
    const entry = this.state.notes.get(
      `${accountId}:${targetUsername.toLowerCase()}`,
    );
    return Promise.resolve(entry === undefined ? null : toMemoryNoteDto(entry));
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
    return Promise.resolve(
      upsertMemoryUserNote(this.state.notes, accountId, input),
    );
  }

  deleteUserNote(accountId: string, targetUsername: string): Promise<boolean> {
    return Promise.resolve(
      this.state.notes.delete(`${accountId}:${targetUsername.toLowerCase()}`),
    );
  }

  getStoryVisit(
    accountId: string,
    itemId: number,
  ): Promise<StoryVisitRecord | null> {
    return Promise.resolve(
      this.state.visits.get(`${accountId}:${String(itemId)}`) ?? null,
    );
  }

  upsertStoryVisit(
    accountId: string,
    itemId: number,
    commentCount: number,
    maxSeenCommentId: number,
  ): Promise<StoryVisitRecord> {
    return Promise.resolve(
      upsertMemoryStoryVisit(this.state.visits, {
        accountId,
        itemId,
        commentCount,
        maxSeenCommentId,
      }),
    );
  }

  listSavedItems(
    accountId: string,
    kind?: SavedKind,
  ): Promise<readonly SavedItemDto[]> {
    return Promise.resolve(
      listMemorySavedItems(this.state.saved, accountId, kind),
    );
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
    },
  ): Promise<void> {
    setMemorySavedItem(this.state.saved, accountId, input);
    return Promise.resolve();
  }

  mergeSyncedFavorites(
    accountId: string,
    itemIds: readonly number[],
  ): Promise<void> {
    mergeMemorySyncedFavorites(this.state.saved, accountId, itemIds);
    return Promise.resolve();
  }

  setUpvotedItem(
    accountId: string,
    itemId: number,
    upvoted: boolean,
  ): Promise<void> {
    setMemoryUpvotedItem(this.state.upvoted, accountId, itemId, upvoted);
    return Promise.resolve();
  }

  mergeSyncedUpvotes(
    accountId: string,
    itemIds: readonly number[],
  ): Promise<void> {
    mergeMemorySyncedUpvotes(this.state.upvoted, accountId, itemIds);
    return Promise.resolve();
  }

  setHiddenItem(
    accountId: string,
    itemId: number,
    hidden: boolean,
    syncedToHn: boolean,
  ): Promise<void> {
    setMemoryHiddenItem(this.state.hidden, {
      accountId,
      itemId,
      isHidden: hidden,
      syncedToHn,
    });
    return Promise.resolve();
  }

  listMuteFilters(accountId: string): Promise<readonly MuteFilterDto[]> {
    return Promise.resolve(
      listMemoryMuteFilters(this.state.muteFilters, accountId),
    );
  }

  addMuteFilter(
    accountId: string,
    kind: MuteFilterKind,
    pattern: string,
  ): Promise<MuteFilterDto> {
    return Promise.resolve(
      addMemoryMuteFilter(this.state.muteFilters, accountId, kind, pattern),
    );
  }

  removeMuteFilter(accountId: string, filterId: string): Promise<boolean> {
    return Promise.resolve(
      removeMemoryMuteFilter(this.state.muteFilters, accountId, filterId),
    );
  }

  getViewerOverlay(
    accountId: string,
    itemIds: readonly number[],
    usernames: readonly string[],
  ): Promise<ViewerOverlay> {
    return Promise.resolve(
      collectMemoryViewerOverlay(this.state, accountId, itemIds, usernames),
    );
  }

  countStoryRankSnapshots(): Promise<number> {
    return Promise.resolve(this.state.rankSnapshots.size);
  }

  upsertStoryRankSnapshots(
    items: readonly UpsertStoryRankInput[],
    clearOtherCurrentRanks: boolean,
  ): Promise<number> {
    return Promise.resolve(
      upsertMemoryRankSnapshots(
        this.state.rankSnapshots,
        items,
        clearOtherCurrentRanks,
      ),
    );
  }

  listChronoStories(input: {
    readonly filter: ChronoFilter;
    readonly beforeTime?: Date | undefined;
    readonly limit: number;
  }): Promise<readonly StoryRankRecord[]> {
    return Promise.resolve(
      queryMemoryChronoStories(this.state.rankSnapshots, input),
    );
  }

  getBestRanksByIds(
    itemIds: readonly number[],
  ): Promise<ReadonlyMap<number, number>> {
    return Promise.resolve(
      getMemoryBestRanksByIds(this.state.rankSnapshots, itemIds),
    );
  }
}
