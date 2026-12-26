import { DEFAULT_ACCOUNT_PREFERENCES } from "@shepherdjerred/orange/shared/choices.ts";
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
import type {
  AccountCategoryPrefRecord,
  CategoryFolderRecord,
  CategoryRuleRecord,
  LlmSpendLedgerInput,
  StoryCategoryScoreRecord,
  StoryEnrichmentRecord,
} from "./store-category-types.ts";
import type {
  AccountRecord,
  SessionRecord,
  StoryRankRecord,
  StoryVisitRecord,
} from "./store-types.ts";

export type StoredNote = {
  readonly id: string;
  readonly accountId: string;
  readonly targetUsername: string;
  readonly targetUsernameLower: string;
  readonly note: string;
  readonly tag: string | null;
  readonly color: NoteColor;
  readonly muted: boolean;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type StoredSavedItem = {
  readonly accountId: string;
  readonly itemId: number;
  readonly kind: SavedKind;
  readonly titleSnapshot: string | null;
  readonly urlSnapshot: string | null;
  readonly authorSnapshot: string | null;
  readonly excerptSnapshot: string | null;
  readonly storyId: number | null;
  readonly createdAt: Date;
};

export type StoredHiddenItem = {
  readonly accountId: string;
  readonly itemId: number;
  readonly syncedToHn: boolean;
  readonly createdAt: Date;
};

export type StoredMuteFilter = {
  readonly id: string;
  readonly accountId: string;
  readonly kind: MuteFilterKind;
  readonly pattern: string;
  readonly createdAt: Date;
};

export type StoredLlmSpendEntry = LlmSpendLedgerInput & {
  readonly createdAt: Date;
};

export type MemoryStoreState = {
  readonly accountsById: Map<string, AccountRecord>;
  readonly accountIdByLower: Map<string, string>;
  readonly sessionsById: Map<string, SessionRecord>;
  readonly sessionIdByHash: Map<string, string>;
  readonly notes: Map<string, StoredNote>;
  readonly visits: Map<string, StoryVisitRecord>;
  readonly saved: Map<string, StoredSavedItem>;
  readonly hidden: Map<string, StoredHiddenItem>;
  readonly upvoted: Map<string, Set<number>>;
  readonly muteFilters: Map<string, StoredMuteFilter>;
  readonly rankSnapshots: Map<number, StoryRankRecord>;
  readonly categoryRules: Map<string, CategoryRuleRecord>;
  readonly categoryPrefs: Map<string, AccountCategoryPrefRecord>;
  readonly categoryFolders: Map<string, CategoryFolderRecord>;
  readonly storyEnrichments: Map<number, StoryEnrichmentRecord>;
  readonly storyCategoryScores: Map<string, StoryCategoryScoreRecord>;
  readonly llmSpendLedger: StoredLlmSpendEntry[];
};

export function createMemoryStoreState(): MemoryStoreState {
  return {
    accountsById: new Map(),
    accountIdByLower: new Map(),
    sessionsById: new Map(),
    sessionIdByHash: new Map(),
    notes: new Map(),
    visits: new Map(),
    saved: new Map(),
    hidden: new Map(),
    upvoted: new Map(),
    muteFilters: new Map(),
    rankSnapshots: new Map(),
    categoryRules: new Map(),
    categoryPrefs: new Map(),
    categoryFolders: new Map(),
    storyEnrichments: new Map(),
    storyCategoryScores: new Map(),
    llmSpendLedger: [],
  };
}

export function toMemoryNoteDto(entry: StoredNote): UserNoteDto {
  return {
    id: entry.id,
    targetUsername: entry.targetUsername,
    note: entry.note,
    tag: entry.tag,
    color: entry.color,
    muted: entry.muted,
    updatedAt: entry.updatedAt.toISOString(),
  };
}

export function toMemorySavedDto(entry: StoredSavedItem): SavedItemDto {
  return {
    itemId: entry.itemId,
    kind: entry.kind,
    titleSnapshot: entry.titleSnapshot,
    urlSnapshot: entry.urlSnapshot,
    authorSnapshot: entry.authorSnapshot,
    excerptSnapshot: entry.excerptSnapshot,
    storyId: entry.storyId,
    createdAt: entry.createdAt.toISOString(),
  };
}

export function toMemoryMuteFilterDto(entry: StoredMuteFilter): MuteFilterDto {
  return {
    id: entry.id,
    kind: entry.kind,
    pattern: entry.pattern,
    createdAt: entry.createdAt.toISOString(),
  };
}

function buildAccountLoginRecord(
  existing: AccountRecord | undefined,
  input: {
    readonly hnUsername: string;
    readonly encryptedHnCookie: string;
    readonly hnKarma: number | null;
  },
): AccountRecord {
  const now = new Date();
  if (existing === undefined) {
    return {
      id: crypto.randomUUID(),
      hnUsername: input.hnUsername,
      hnUsernameLower: input.hnUsername.toLowerCase(),
      encryptedHnCookie: input.encryptedHnCookie,
      hnSessionValid: true,
      hnKarma: input.hnKarma,
      hnSyncedAt: null,
      preferences: { ...DEFAULT_ACCOUNT_PREFERENCES },
      createdAt: now,
      updatedAt: now,
    };
  }
  return {
    ...existing,
    hnUsername: input.hnUsername,
    encryptedHnCookie: input.encryptedHnCookie,
    hnSessionValid: true,
    hnKarma: input.hnKarma ?? existing.hnKarma,
    updatedAt: now,
  };
}

export function upsertMemoryAccountLogin(
  state: MemoryStoreState,
  input: {
    readonly hnUsername: string;
    readonly encryptedHnCookie: string;
    readonly hnKarma: number | null;
  },
): AccountRecord {
  const lower = input.hnUsername.toLowerCase();
  const existingId = state.accountIdByLower.get(lower);
  const existing =
    existingId === undefined ? undefined : state.accountsById.get(existingId);
  const record = buildAccountLoginRecord(existing, input);
  state.accountsById.set(record.id, record);
  state.accountIdByLower.set(lower, record.id);
  return record;
}

export function updateMemoryAccount(
  state: MemoryStoreState,
  accountId: string,
  updater: (existing: AccountRecord, now: Date) => AccountRecord,
): void {
  const existing = state.accountsById.get(accountId);
  if (existing !== undefined) {
    state.accountsById.set(accountId, updater(existing, new Date()));
  }
}

export function updateMemoryPreferences(
  state: MemoryStoreState,
  accountId: string,
  patch: Partial<AccountPreferences>,
): AccountPreferences {
  const existing = state.accountsById.get(accountId);
  if (existing === undefined) {
    throw new Error(`Account not found: ${accountId}`);
  }
  const nextPrefs: AccountPreferences = { ...existing.preferences, ...patch };
  state.accountsById.set(accountId, {
    ...existing,
    preferences: nextPrefs,
    updatedAt: new Date(),
  });
  return nextPrefs;
}

export function createMemorySession(
  state: MemoryStoreState,
  input: {
    readonly accountId: string;
    readonly tokenHash: string;
    readonly userAgent: string | null;
    readonly expiresAt: Date;
  },
): SessionRecord {
  const now = new Date();
  const record: SessionRecord = {
    id: crypto.randomUUID(),
    accountId: input.accountId,
    tokenHash: input.tokenHash,
    userAgent: input.userAgent,
    expiresAt: input.expiresAt,
    lastSeenAt: now,
    createdAt: now,
  };
  state.sessionsById.set(record.id, record);
  state.sessionIdByHash.set(record.tokenHash, record.id);
  return record;
}

export function findMemorySessionByTokenHash(
  state: MemoryStoreState,
  tokenHash: string,
): {
  readonly session: SessionRecord;
  readonly account: AccountRecord;
} | null {
  const sessionId = state.sessionIdByHash.get(tokenHash);
  if (sessionId === undefined) return null;
  const session = state.sessionsById.get(sessionId);
  if (session === undefined) return null;
  if (session.expiresAt.getTime() <= Date.now()) {
    state.sessionsById.delete(sessionId);
    state.sessionIdByHash.delete(tokenHash);
    return null;
  }
  const account = state.accountsById.get(session.accountId);
  return account === undefined ? null : { session, account };
}

export function touchMemorySession(
  state: MemoryStoreState,
  sessionId: string,
  expiresAt: Date,
): void {
  const existing = state.sessionsById.get(sessionId);
  if (existing !== undefined) {
    state.sessionsById.set(sessionId, {
      ...existing,
      lastSeenAt: new Date(),
      expiresAt,
    });
  }
}

export function deleteMemorySession(
  state: MemoryStoreState,
  sessionId: string,
): void {
  const existing = state.sessionsById.get(sessionId);
  if (existing !== undefined) {
    state.sessionsById.delete(sessionId);
    state.sessionIdByHash.delete(existing.tokenHash);
  }
}

export function deleteMemoryAccountSessions(
  state: MemoryStoreState,
  accountId: string,
  exceptSessionId?: string,
): void {
  for (const [id, session] of state.sessionsById.entries()) {
    if (id !== exceptSessionId && session.accountId === accountId) {
      state.sessionsById.delete(id);
      state.sessionIdByHash.delete(session.tokenHash);
    }
  }
}

export function listMemoryActiveSessions(
  sessions: ReadonlyMap<string, SessionRecord>,
  accountId: string,
  currentSessionId: string,
): readonly ViewerSessionInfo[] {
  const nowMs = Date.now();
  const list: ViewerSessionInfo[] = [];
  for (const session of sessions.values()) {
    if (
      session.accountId === accountId &&
      session.expiresAt.getTime() > nowMs
    ) {
      list.push({
        id: session.id,
        userAgent: session.userAgent,
        createdAt: session.createdAt.toISOString(),
        lastSeenAt: session.lastSeenAt.toISOString(),
        expiresAt: session.expiresAt.toISOString(),
        current: session.id === currentSessionId,
      });
    }
  }
  list.sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
  return list;
}

export function revokeMemorySession(
  state: MemoryStoreState,
  accountId: string,
  sessionId: string,
): boolean {
  const existing = state.sessionsById.get(sessionId);
  if (existing === undefined || existing.accountId !== accountId) {
    return false;
  }
  state.sessionsById.delete(sessionId);
  state.sessionIdByHash.delete(existing.tokenHash);
  return true;
}
