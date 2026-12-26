import type { UpstreamItemSummary } from "./hn-upstream/types.ts";
import type {
  MuteFilterDto,
  MuteFilterKind,
  NoteColor,
  SavedItemDto,
  SavedKind,
  UserNoteDto,
} from "@shepherdjerred/orange/shared/types.ts";
import {
  toMemoryMuteFilterDto,
  toMemoryNoteDto,
  toMemorySavedDto,
  type MemoryStoreState,
  type StoredHiddenItem,
  type StoredMuteFilter,
  type StoredNote,
  type StoredSavedItem,
} from "./store-memory-helpers.ts";
import type { StoryVisitRecord, ViewerOverlay } from "./store-types.ts";

export function listMemoryUserNotes(
  notes: ReadonlyMap<string, StoredNote>,
  accountId: string,
): readonly UserNoteDto[] {
  const items: StoredNote[] = [];
  for (const note of notes.values()) {
    if (note.accountId === accountId) items.push(note);
  }
  items.sort(
    (a, b) =>
      b.updatedAt.getTime() - a.updatedAt.getTime() ||
      a.targetUsername.localeCompare(b.targetUsername),
  );
  return items.map((item) => toMemoryNoteDto(item));
}

export function upsertMemoryUserNote(
  notes: Map<string, StoredNote>,
  accountId: string,
  input: {
    readonly targetUsername: string;
    readonly note: string;
    readonly tag: string | null;
    readonly color: NoteColor;
    readonly muted: boolean;
  },
): UserNoteDto {
  const lower = input.targetUsername.toLowerCase();
  const key = `${accountId}:${lower}`;
  const existing = notes.get(key);
  const now = new Date();
  const entry: StoredNote = {
    id: existing?.id ?? crypto.randomUUID(),
    accountId,
    targetUsername: input.targetUsername,
    targetUsernameLower: lower,
    note: input.note,
    tag: input.tag,
    color: input.color,
    muted: input.muted,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  notes.set(key, entry);
  return toMemoryNoteDto(entry);
}

export function upsertMemoryStoryVisit(
  visits: Map<string, StoryVisitRecord>,
  input: {
    readonly accountId: string;
    readonly itemId: number;
    readonly commentCount: number;
    readonly maxSeenCommentId: number;
  },
): StoryVisitRecord {
  const key = `${input.accountId}:${String(input.itemId)}`;
  const existing = visits.get(key);
  const record: StoryVisitRecord = {
    accountId: input.accountId,
    itemId: input.itemId,
    lastVisitedAt: new Date(),
    lastCommentCount: input.commentCount,
    maxSeenCommentId: Math.max(
      existing?.maxSeenCommentId ?? 0,
      input.maxSeenCommentId,
    ),
    visitedCount: (existing?.visitedCount ?? 0) + 1,
  };
  visits.set(key, record);
  return record;
}

export function listMemorySavedItems(
  saved: ReadonlyMap<string, StoredSavedItem>,
  accountId: string,
  kind?: SavedKind,
): readonly SavedItemDto[] {
  const items: StoredSavedItem[] = [];
  for (const entry of saved.values()) {
    if (
      entry.accountId === accountId &&
      (kind === undefined || entry.kind === kind)
    ) {
      items.push(entry);
    }
  }
  items.sort(
    (a, b) =>
      b.createdAt.getTime() - a.createdAt.getTime() || b.itemId - a.itemId,
  );
  return items.map((item) => toMemorySavedDto(item));
}

function pickOrKeep<T>(next: T | null | undefined, prev: T | null): T | null {
  return next ?? prev;
}

export function setMemorySavedItem(
  saved: Map<string, StoredSavedItem>,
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
): void {
  const key = `${accountId}:${String(input.itemId)}:${input.kind}`;
  if (!input.saved) {
    saved.delete(key);
    return;
  }
  const existing = saved.get(key);
  saved.set(key, {
    accountId,
    itemId: input.itemId,
    kind: input.kind,
    titleSnapshot: pickOrKeep(
      input.titleSnapshot,
      existing?.titleSnapshot ?? null,
    ),
    urlSnapshot: pickOrKeep(input.urlSnapshot, existing?.urlSnapshot ?? null),
    authorSnapshot: pickOrKeep(
      input.authorSnapshot,
      existing?.authorSnapshot ?? null,
    ),
    excerptSnapshot: existing?.excerptSnapshot ?? null,
    storyId: pickOrKeep(input.storyId, existing?.storyId ?? null),
    createdAt: existing?.createdAt ?? new Date(),
  });
}

export function describeMemorySavedItems(
  saved: Map<string, StoredSavedItem>,
  accountId: string,
  summaries: readonly UpstreamItemSummary[],
): void {
  const byId = new Map(summaries.map((summary) => [summary.id, summary]));
  for (const [key, entry] of saved) {
    const summary = byId.get(entry.itemId);
    if (
      summary === undefined ||
      entry.accountId !== accountId ||
      entry.titleSnapshot !== null
    ) {
      continue;
    }
    saved.set(key, {
      ...entry,
      titleSnapshot: summary.title,
      urlSnapshot: summary.url,
      authorSnapshot: summary.by,
      excerptSnapshot: summary.excerpt,
      storyId: summary.storyId,
    });
  }
}

export function mergeMemorySyncedFavorites(
  saved: Map<string, StoredSavedItem>,
  accountId: string,
  itemIds: readonly number[],
): void {
  const now = new Date();
  for (const itemId of itemIds) {
    const key = `${accountId}:${String(itemId)}:HN_FAVORITE`;
    if (!saved.has(key)) {
      saved.set(key, {
        accountId,
        itemId,
        kind: "HN_FAVORITE",
        titleSnapshot: null,
        urlSnapshot: null,
        authorSnapshot: null,
        excerptSnapshot: null,
        storyId: null,
        createdAt: now,
      });
    }
  }
}

export function setMemoryUpvotedItem(
  upvoted: Map<string, Set<number>>,
  accountId: string,
  itemId: number,
  isUpvoted: boolean,
): void {
  let set = upvoted.get(accountId);
  if (isUpvoted) {
    if (set === undefined) {
      set = new Set<number>();
      upvoted.set(accountId, set);
    }
    set.add(itemId);
  } else {
    set?.delete(itemId);
  }
}

export function mergeMemorySyncedUpvotes(
  upvoted: Map<string, Set<number>>,
  accountId: string,
  itemIds: readonly number[],
): void {
  let set = upvoted.get(accountId);
  if (set === undefined) {
    set = new Set<number>();
    upvoted.set(accountId, set);
  }
  for (const itemId of itemIds) set.add(itemId);
}

export function setMemoryHiddenItem(
  hidden: Map<string, StoredHiddenItem>,
  input: {
    readonly accountId: string;
    readonly itemId: number;
    readonly isHidden: boolean;
    readonly syncedToHn: boolean;
  },
): void {
  const key = `${input.accountId}:${String(input.itemId)}`;
  if (!input.isHidden) {
    hidden.delete(key);
    return;
  }
  const existing = hidden.get(key);
  hidden.set(key, {
    accountId: input.accountId,
    itemId: input.itemId,
    syncedToHn: input.syncedToHn || (existing?.syncedToHn ?? false),
    createdAt: existing?.createdAt ?? new Date(),
  });
}

export function listMemoryMuteFilters(
  muteFilters: ReadonlyMap<string, StoredMuteFilter>,
  accountId: string,
): readonly MuteFilterDto[] {
  const list: StoredMuteFilter[] = [];
  for (const filter of muteFilters.values()) {
    if (filter.accountId === accountId) list.push(filter);
  }
  list.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  return list.map((item) => toMemoryMuteFilterDto(item));
}

export function addMemoryMuteFilter(
  filters: Map<string, StoredMuteFilter>,
  accountId: string,
  kind: MuteFilterKind,
  pattern: string,
): MuteFilterDto {
  const normalized = pattern.trim().toLowerCase();
  for (const existing of filters.values()) {
    if (
      existing.accountId === accountId &&
      existing.kind === kind &&
      existing.pattern === normalized
    ) {
      return toMemoryMuteFilterDto(existing);
    }
  }
  const entry: StoredMuteFilter = {
    id: crypto.randomUUID(),
    accountId,
    kind,
    pattern: normalized,
    createdAt: new Date(),
  };
  filters.set(entry.id, entry);
  return toMemoryMuteFilterDto(entry);
}

export function removeMemoryMuteFilter(
  muteFilters: Map<string, StoredMuteFilter>,
  accountId: string,
  filterId: string,
): boolean {
  const existing = muteFilters.get(filterId);
  if (existing === undefined || existing.accountId !== accountId) {
    return false;
  }
  muteFilters.delete(filterId);
  return true;
}

function collectNotesForOverlay(
  notes: ReadonlyMap<string, StoredNote>,
  accountId: string,
  usernames: readonly string[],
): Map<string, UserNoteDto> {
  const notesByUsernameLower = new Map<string, UserNoteDto>();
  for (const username of usernames) {
    const lower = username.toLowerCase();
    const entry = notes.get(`${accountId}:${lower}`);
    if (entry !== undefined) {
      notesByUsernameLower.set(lower, toMemoryNoteDto(entry));
    }
  }
  return notesByUsernameLower;
}

function collectItemOverlaySets(
  state: MemoryStoreState,
  accountId: string,
  itemIds: readonly number[],
) {
  const accountUpvotes = state.upvoted.get(accountId);
  const visitsByItemId = new Map<number, StoryVisitRecord>();
  const upvotedIds = new Set<number>();
  const bookmarkedIds = new Set<number>();
  const favoritedIds = new Set<number>();
  const hiddenIds = new Set<number>();

  for (const itemId of itemIds) {
    const itemKey = `${accountId}:${String(itemId)}`;
    const visit = state.visits.get(itemKey);
    if (visit !== undefined) visitsByItemId.set(itemId, visit);
    if (accountUpvotes?.has(itemId) === true) upvotedIds.add(itemId);
    if (state.saved.has(`${itemKey}:BOOKMARK`)) bookmarkedIds.add(itemId);
    if (state.saved.has(`${itemKey}:HN_FAVORITE`)) favoritedIds.add(itemId);
    if (state.hidden.has(itemKey)) hiddenIds.add(itemId);
  }
  return {
    visitsByItemId,
    upvotedIds,
    bookmarkedIds,
    favoritedIds,
    hiddenIds,
  };
}

export function collectMemoryViewerOverlay(
  state: MemoryStoreState,
  accountId: string,
  itemIds: readonly number[],
  usernames: readonly string[],
): ViewerOverlay {
  const notesByUsernameLower = collectNotesForOverlay(
    state.notes,
    accountId,
    usernames,
  );
  const itemSets = collectItemOverlaySets(state, accountId, itemIds);
  const filters: MuteFilterDto[] = [];
  for (const filter of state.muteFilters.values()) {
    if (filter.accountId === accountId) {
      filters.push(toMemoryMuteFilterDto(filter));
    }
  }
  return {
    notesByUsernameLower,
    ...itemSets,
    muteFilters: filters,
  };
}
