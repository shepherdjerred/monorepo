import { DEFAULT_ACCOUNT_PREFERENCES } from "@shepherdjerred/orange/shared/choices.ts";
import type {
  AccountPreferences,
  CommentNode,
  MuteFilterDto,
  SearchHit,
  StoryDetail,
  StoryItem,
  UserNoteDto,
} from "@shepherdjerred/orange/shared/types.ts";
import type {
  UpstreamComment,
  UpstreamItemDetail,
  UpstreamSearchHit,
  UpstreamStory,
} from "./hn-upstream/types.ts";
import type {
  StoryRankRecord,
  StoryVisitRecord,
  ViewerOverlay,
} from "./store-types.ts";

export const EMPTY_VIEWER_OVERLAY: ViewerOverlay = {
  notesByUsernameLower: new Map(),
  visitsByItemId: new Map(),
  upvotedIds: new Set(),
  bookmarkedIds: new Set(),
  favoritedIds: new Set(),
  hiddenIds: new Set(),
  muteFilters: [],
};

export function shouldDimMuted(
  account: { readonly preferences: AccountPreferences } | null,
): boolean {
  return (account?.preferences ?? DEFAULT_ACCOUNT_PREFERENCES)
    .dimMutedSubmissions;
}

export type HydrateStoriesOptions = {
  readonly bestRanks?: ReadonlyMap<number, number> | undefined;
  readonly dimMutedSubmissions?: boolean | undefined;
};

function matchesDomainPattern(
  domain: string | null,
  rawPattern: string,
): boolean {
  if (domain === null) return false;
  const normalizedDomain = domain.toLowerCase();
  const pattern = rawPattern.trim().toLowerCase();
  if (pattern.length === 0) return false;
  return (
    normalizedDomain === pattern ||
    normalizedDomain.endsWith(`.${pattern}`) ||
    normalizedDomain.startsWith(`${pattern}/`)
  );
}

function findFilteredReason(input: {
  readonly domain: string | null;
  readonly title: string;
  readonly by: string;
  readonly authorNote: UserNoteDto | null;
  readonly muteFilters: readonly MuteFilterDto[];
  readonly dimMutedSubmissions: boolean;
}): string | null {
  const lowerTitle = input.title.toLowerCase();
  for (const filter of input.muteFilters) {
    if (
      filter.kind === "DOMAIN" &&
      matchesDomainPattern(input.domain, filter.pattern)
    ) {
      return `domain:${filter.pattern}`;
    }
    if (filter.kind === "KEYWORD") {
      const keyword = filter.pattern.trim().toLowerCase();
      if (keyword.length > 0 && lowerTitle.includes(keyword)) {
        return `keyword:${filter.pattern}`;
      }
    }
  }
  if (input.dimMutedSubmissions && input.authorNote?.muted === true) {
    return `muted-user:${input.by}`;
  }
  return null;
}

function hydrateStoryFields(input: {
  readonly id: number;
  readonly title: string;
  readonly domain: string | null;
  readonly by: string;
  readonly descendants: number;
  readonly overlay: ViewerOverlay;
  readonly dimMutedSubmissions: boolean;
}) {
  const authorNote =
    input.overlay.notesByUsernameLower.get(input.by.toLowerCase()) ?? null;
  const visit = input.overlay.visitsByItemId.get(input.id);
  const visited = visit !== undefined;
  const newCommentsCount = visited
    ? Math.max(0, input.descendants - visit.lastCommentCount)
    : 0;
  const filteredReason = findFilteredReason({
    domain: input.domain,
    title: input.title,
    by: input.by,
    authorNote,
    muteFilters: input.overlay.muteFilters,
    dimMutedSubmissions: input.dimMutedSubmissions,
  });

  return {
    upvoted: input.overlay.upvotedIds.has(input.id),
    bookmarked: input.overlay.bookmarkedIds.has(input.id),
    favorited: input.overlay.favoritedIds.has(input.id),
    hidden: input.overlay.hiddenIds.has(input.id),
    visited,
    newCommentsCount,
    filteredReason,
    authorNote,
  };
}

export function hydrateStories(
  stories: readonly UpstreamStory[],
  overlay: ViewerOverlay,
  rankOffset: number | null,
  bestRanksOrOptions?: ReadonlyMap<number, number> | HydrateStoriesOptions,
): StoryItem[] {
  let bestRanks: ReadonlyMap<number, number> | undefined;
  let dimMutedSubmissions = true;
  if (bestRanksOrOptions !== undefined) {
    if ("get" in bestRanksOrOptions) {
      bestRanks = bestRanksOrOptions;
    } else {
      bestRanks = bestRanksOrOptions.bestRanks;
      dimMutedSubmissions = bestRanksOrOptions.dimMutedSubmissions ?? true;
    }
  }

  return stories.map((story, index) => ({
    id: story.id,
    rank: rankOffset === null ? null : rankOffset + index + 1,
    bestRank: bestRanks?.get(story.id) ?? null,
    title: story.title,
    url: story.url,
    domain: story.domain,
    by: story.by,
    score: story.score,
    descendants: story.descendants,
    time: story.time,
    itemType: story.itemType,
    dead: story.dead,
    ...hydrateStoryFields({
      id: story.id,
      title: story.title,
      domain: story.domain,
      by: story.by,
      descendants: story.descendants,
      overlay,
      dimMutedSubmissions,
    }),
  }));
}

export function hydrateChronoStories(
  records: readonly StoryRankRecord[],
  overlay: ViewerOverlay,
  dimMutedSubmissions = true,
): StoryItem[] {
  return records.map((record) => ({
    id: record.itemId,
    rank: record.currentRank,
    bestRank: record.bestRank,
    title: record.title,
    url: record.url,
    domain: record.domain,
    by: record.by,
    score: record.score,
    descendants: record.descendants,
    time: Math.floor(record.storyTime.getTime() / 1000),
    itemType: "story",
    dead: false,
    ...hydrateStoryFields({
      id: record.itemId,
      title: record.title,
      domain: record.domain,
      by: record.by,
      descendants: record.descendants,
      overlay,
      dimMutedSubmissions,
    }),
  }));
}

export function hydrateCommentList(input: {
  readonly comments: readonly UpstreamComment[];
  readonly depth: number;
  readonly opLower: string;
  readonly overlay: ViewerOverlay;
  readonly previousVisit: StoryVisitRecord | null;
  readonly newCommentIds: number[];
}): CommentNode[] {
  const prevVisitedMs = input.previousVisit?.lastVisitedAt.getTime() ?? null;
  const maxSeenId = input.previousVisit?.maxSeenCommentId ?? 0;

  return input.comments.map((comment) => {
    const isNewSinceLastVisit =
      input.previousVisit !== null &&
      !comment.deleted &&
      (comment.id > maxSeenId ||
        (prevVisitedMs !== null && comment.time * 1000 > prevVisitedMs));

    if (isNewSinceLastVisit) {
      input.newCommentIds.push(comment.id);
    }

    const children = hydrateCommentList({
      comments: comment.children,
      depth: input.depth + 1,
      opLower: input.opLower,
      overlay: input.overlay,
      previousVisit: input.previousVisit,
      newCommentIds: input.newCommentIds,
    });

    let descendantCount = 0;
    for (const child of children) {
      descendantCount += 1 + child.descendantCount;
    }

    const byLower = comment.by?.toLowerCase() ?? null;
    const isOp =
      byLower !== null && input.opLower.length > 0 && byLower === input.opLower;

    return {
      id: comment.id,
      parentId: comment.parentId,
      by: comment.by,
      time: comment.time,
      blocks: comment.blocks,
      deleted: comment.deleted,
      dead: comment.dead,
      depth: input.depth,
      descendantCount,
      isOp,
      isNewSinceLastVisit,
      upvoted: input.overlay.upvotedIds.has(comment.id),
      favorited: input.overlay.favoritedIds.has(comment.id),
      authorNote:
        byLower === null
          ? null
          : (input.overlay.notesByUsernameLower.get(byLower) ?? null),
      children,
    };
  });
}

export function hydrateItemDetail(
  detail: UpstreamItemDetail,
  overlay: ViewerOverlay,
  previousVisit: StoryVisitRecord | null,
): StoryDetail {
  const newCommentIds: number[] = [];
  const comments = hydrateCommentList({
    comments: detail.comments,
    depth: 0,
    opLower: detail.itemType === "comment" ? "" : detail.by.toLowerCase(),
    overlay,
    previousVisit,
    newCommentIds,
  });

  return {
    id: detail.id,
    title: detail.title,
    url: detail.url,
    domain: detail.domain,
    by: detail.by,
    score: detail.score,
    descendants: detail.descendants,
    time: detail.time,
    itemType: detail.itemType,
    ...(detail.dead === undefined ? {} : { dead: detail.dead }),
    parentId: detail.parentId,
    storyId: detail.storyId,
    storyTitle: detail.storyTitle,
    ...(detail.pollOptions === undefined
      ? {}
      : { pollOptions: detail.pollOptions }),
    textBlocks: detail.textBlocks,
    upvoted: overlay.upvotedIds.has(detail.id),
    bookmarked: overlay.bookmarkedIds.has(detail.id),
    favorited: overlay.favoritedIds.has(detail.id),
    hidden: overlay.hiddenIds.has(detail.id),
    authorNote:
      overlay.notesByUsernameLower.get(detail.by.toLowerCase()) ?? null,
    previousVisit:
      previousVisit === null
        ? null
        : {
            lastVisitedAt: previousVisit.lastVisitedAt.toISOString(),
            lastCommentCount: previousVisit.lastCommentCount,
            maxSeenCommentId: previousVisit.maxSeenCommentId,
          },
    newCommentIds,
    comments,
    source: detail.source,
  };
}

export function hydrateSearchHits(
  hits: readonly UpstreamSearchHit[],
  overlay: ViewerOverlay,
): SearchHit[] {
  return hits.map((hit) => ({
    ...hit,
    authorNote: overlay.notesByUsernameLower.get(hit.by.toLowerCase()) ?? null,
  }));
}

function collectCommentUsernames(
  comments: readonly UpstreamComment[],
  into: Set<string>,
): void {
  for (const comment of comments) {
    if (comment.by !== null && comment.by.length > 0) {
      into.add(comment.by);
    }
    collectCommentUsernames(comment.children, into);
  }
}

export function collectItemUsernames(detail: UpstreamItemDetail): string[] {
  const names = new Set<string>();
  if (detail.by.length > 0) {
    names.add(detail.by);
  }
  collectCommentUsernames(detail.comments, names);
  return [...names];
}

function collectCommentIds(
  comments: readonly UpstreamComment[],
  into: Set<number>,
): void {
  for (const comment of comments) {
    into.add(comment.id);
    collectCommentIds(comment.children, into);
  }
}

export function collectItemIds(detail: UpstreamItemDetail): number[] {
  const ids = new Set<number>([detail.id]);
  collectCommentIds(detail.comments, ids);
  return [...ids];
}

export function maxCommentIdInTree(
  comments: readonly UpstreamComment[],
): number {
  let maxId = 0;
  for (const comment of comments) {
    if (comment.id > maxId) maxId = comment.id;
    const childMax = maxCommentIdInTree(comment.children);
    if (childMax > maxId) maxId = childMax;
  }
  return maxId;
}
