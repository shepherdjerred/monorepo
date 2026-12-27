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
import type { HnCategoryStore } from "./store-category-types.ts";

export type AccountRecord = {
  readonly id: string;
  readonly hnUsername: string;
  readonly hnUsernameLower: string;
  readonly encryptedHnCookie: string;
  readonly hnSessionValid: boolean;
  readonly hnKarma: number | null;
  readonly hnSyncedAt: Date | null;
  readonly preferences: AccountPreferences;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type SessionRecord = {
  readonly id: string;
  readonly accountId: string;
  readonly tokenHash: string;
  readonly userAgent: string | null;
  readonly expiresAt: Date;
  readonly lastSeenAt: Date;
  readonly createdAt: Date;
};

export type StoryVisitRecord = {
  readonly accountId: string;
  readonly itemId: number;
  readonly lastVisitedAt: Date;
  readonly lastCommentCount: number;
  readonly maxSeenCommentId: number;
  readonly visitedCount: number;
};

export type StoryRankRecord = {
  readonly itemId: number;
  readonly title: string;
  readonly url: string | null;
  readonly domain: string | null;
  readonly by: string;
  readonly storyTime: Date;
  readonly bestRank: number;
  readonly currentRank: number | null;
  readonly score: number;
  readonly descendants: number;
  readonly firstSeenAt: Date;
  readonly lastSeenAt: Date;
  /** First time the story was ranked 30 or better; null if it never was. */
  readonly frontPageAt: Date | null;
};

export type UpsertStoryRankInput = {
  readonly itemId: number;
  readonly title: string;
  readonly url: string | null;
  readonly domain: string | null;
  readonly by: string;
  readonly storyTime: Date;
  readonly rank: number;
  readonly currentRank: number | null;
  readonly score: number;
  readonly descendants: number;
  /** Recorded only if the story has no earlier front-page time. */
  readonly frontPageAt: Date | null;
};

export type ViewerOverlay = {
  readonly notesByUsernameLower: ReadonlyMap<string, UserNoteDto>;
  readonly visitsByItemId: ReadonlyMap<number, StoryVisitRecord>;
  readonly upvotedIds: ReadonlySet<number>;
  readonly bookmarkedIds: ReadonlySet<number>;
  readonly favoritedIds: ReadonlySet<number>;
  readonly hiddenIds: ReadonlySet<number>;
  readonly muteFilters: readonly MuteFilterDto[];
};

export type HnStore = HnCategoryStore & {
  readonly ping: () => Promise<boolean>;
  readonly close: () => Promise<void>;

  readonly findAccountById: (id: string) => Promise<AccountRecord | null>;
  readonly findAccountByUsername: (
    username: string,
  ) => Promise<AccountRecord | null>;
  readonly upsertAccountLogin: (input: {
    readonly hnUsername: string;
    readonly encryptedHnCookie: string;
    readonly hnKarma: number | null;
  }) => Promise<AccountRecord>;
  readonly updateAccountCookie: (
    accountId: string,
    encryptedHnCookie: string,
    valid: boolean,
  ) => Promise<void>;
  readonly markHnSessionValid: (
    accountId: string,
    valid: boolean,
  ) => Promise<void>;
  readonly markHnSynced: (
    accountId: string,
    karma: number | null,
  ) => Promise<void>;
  readonly updatePreferences: (
    accountId: string,
    patch: Partial<AccountPreferences>,
  ) => Promise<AccountPreferences>;

  readonly createSession: (input: {
    readonly accountId: string;
    readonly tokenHash: string;
    readonly userAgent: string | null;
    readonly expiresAt: Date;
  }) => Promise<SessionRecord>;
  readonly findSessionByTokenHash: (tokenHash: string) => Promise<{
    readonly session: SessionRecord;
    readonly account: AccountRecord;
  } | null>;
  readonly touchSession: (sessionId: string, expiresAt: Date) => Promise<void>;
  readonly deleteSession: (sessionId: string) => Promise<void>;
  readonly deleteAccountSessions: (
    accountId: string,
    exceptSessionId?: string,
  ) => Promise<void>;
  readonly listSessions: (
    accountId: string,
    currentSessionId: string,
  ) => Promise<readonly ViewerSessionInfo[]>;
  readonly revokeSession: (
    accountId: string,
    sessionId: string,
  ) => Promise<boolean>;

  readonly listUserNotes: (
    accountId: string,
  ) => Promise<readonly UserNoteDto[]>;
  readonly getUserNote: (
    accountId: string,
    targetUsername: string,
  ) => Promise<UserNoteDto | null>;
  readonly upsertUserNote: (
    accountId: string,
    input: {
      readonly targetUsername: string;
      readonly note: string;
      readonly tag: string | null;
      readonly color: NoteColor;
      readonly muted: boolean;
    },
  ) => Promise<UserNoteDto>;
  readonly deleteUserNote: (
    accountId: string,
    targetUsername: string,
  ) => Promise<boolean>;

  readonly getStoryVisit: (
    accountId: string,
    itemId: number,
  ) => Promise<StoryVisitRecord | null>;
  readonly upsertStoryVisit: (
    accountId: string,
    itemId: number,
    commentCount: number,
    maxSeenCommentId: number,
  ) => Promise<StoryVisitRecord>;

  readonly listSavedItems: (
    accountId: string,
    kind?: SavedKind,
  ) => Promise<readonly SavedItemDto[]>;
  readonly setSavedItem: (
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
  ) => Promise<void>;
  /** Fills in saved items that were stored with only an ID. */
  readonly describeSavedItems: (
    accountId: string,
    summaries: readonly UpstreamItemSummary[],
  ) => Promise<void>;
  readonly mergeSyncedFavorites: (
    accountId: string,
    itemIds: readonly number[],
  ) => Promise<void>;
  readonly listUpvotedItemIds: (
    accountId: string,
  ) => Promise<readonly number[]>;
  readonly listHiddenItemIds: (accountId: string) => Promise<readonly number[]>;
  readonly mergeSyncedHidden: (
    accountId: string,
    itemIds: readonly number[],
  ) => Promise<void>;

  readonly setUpvotedItem: (
    accountId: string,
    itemId: number,
    upvoted: boolean,
  ) => Promise<void>;
  readonly mergeSyncedUpvotes: (
    accountId: string,
    itemIds: readonly number[],
  ) => Promise<void>;

  readonly setHiddenItem: (
    accountId: string,
    itemId: number,
    hidden: boolean,
    syncedToHn: boolean,
  ) => Promise<void>;

  readonly listMuteFilters: (
    accountId: string,
  ) => Promise<readonly MuteFilterDto[]>;
  readonly addMuteFilter: (
    accountId: string,
    kind: MuteFilterKind,
    pattern: string,
  ) => Promise<MuteFilterDto>;
  readonly removeMuteFilter: (
    accountId: string,
    filterId: string,
  ) => Promise<boolean>;

  readonly getViewerOverlay: (
    accountId: string,
    itemIds: readonly number[],
    usernames: readonly string[],
  ) => Promise<ViewerOverlay>;

  readonly upsertStoryRankSnapshots: (
    items: readonly UpsertStoryRankInput[],
    clearOtherCurrentRanks: boolean,
  ) => Promise<number>;
  /** Every tracked story, newest submission first. */
  readonly listTrackedStories: (
    limit: number,
  ) => Promise<readonly StoryRankRecord[]>;
  /** Stories that reached the front page in `[from, to)`. */
  readonly listFrontPageStories: (
    from: Date,
    to: Date,
  ) => Promise<readonly StoryRankRecord[]>;
  /** Stories ranked `maxRank` or better in the latest snapshot. */
  readonly listCurrentFrontPageStories: (
    maxRank: number,
  ) => Promise<readonly StoryRankRecord[]>;
  /** The most recent front-page time, optionally before a given moment. */
  readonly latestFrontPageAt: (before: Date | null) => Promise<Date | null>;
  readonly getBestRanksByIds: (
    itemIds: readonly number[],
  ) => Promise<ReadonlyMap<number, number>>;
};
