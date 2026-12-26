import type {
  FeedKind,
  SearchQueryInput,
} from "@shepherdjerred/orange/shared/types.ts";
import {
  commentToSearchHit,
  storyToSearchHit,
  toUpstreamComment,
  toUpstreamStory,
  type MutableComment,
  type MutableStory,
  type SeedUser,
} from "./fixture-seeds.ts";
import { summarizeHit } from "./item-summary.ts";
import { parseHnHtmlToBlocks } from "./rich-text.ts";
import type {
  UpstreamFeedPage,
  UpstreamItemDetail,
  UpstreamItemSummary,
  UpstreamSearchHit,
  UpstreamSearchResult,
  UpstreamStory,
  UpstreamUserProfile,
} from "./types.ts";

export type FixtureState = {
  stories: MutableStory[];
  storiesById: Map<number, MutableStory>;
  commentsById: Map<number, MutableComment>;
  usersByName: Map<string, SeedUser>;
  nextId: number;
};

export const SECONDS_PER_DAY = 86_400;
const PAGE_SIZE_SEARCH = 30;
const RANGE_DAYS: Record<Exclude<SearchQueryInput["range"], "all">, number> = {
  "24h": 1,
  week: 7,
  month: 30,
  year: 365,
};

function selectFeedStories(
  kind: FeedKind,
  stories: readonly MutableStory[],
): MutableStory[] {
  const nonJobs = stories.filter((s) => s.base.itemType !== "job");
  switch (kind) {
    case "top": {
      return [...nonJobs];
    }
    case "new": {
      return [...nonJobs].sort((a, b) => b.base.time - a.base.time);
    }
    case "best": {
      return [...nonJobs].sort((a, b) => b.base.score - a.base.score);
    }
    case "ask": {
      return nonJobs.filter((s) => s.base.title.startsWith("Ask HN:"));
    }
    case "show": {
      return nonJobs.filter((s) => s.base.title.startsWith("Show HN:"));
    }
    case "jobs": {
      return stories.filter((s) => s.base.itemType === "job");
    }
  }
}

function matchesText(haystack: string, query: string): boolean {
  return (
    query.length === 0 || haystack.toLowerCase().includes(query.toLowerCase())
  );
}

function matchesAuthor(
  author: string | null,
  filter: string | undefined,
): boolean {
  return filter === undefined || filter.length === 0 || author === filter;
}

function collectStoryHits(
  stories: readonly MutableStory[],
  input: SearchQueryInput,
  cutoff: number | null,
): UpstreamSearchHit[] {
  const hits: UpstreamSearchHit[] = [];
  for (const s of stories) {
    if (!matchesAuthor(s.base.by, input.author)) continue;
    if (cutoff !== null && s.base.time <= cutoff) continue;
    if (input.minPoints !== undefined && s.base.score < input.minPoints)
      continue;
    if (
      matchesText(`${s.base.title} ${s.base.url ?? ""} ${s.rawText}`, input.q)
    )
      hits.push(storyToSearchHit(s));
  }
  return hits;
}

function collectCommentHits(
  state: FixtureState,
  input: SearchQueryInput,
  cutoff: number | null,
): UpstreamSearchHit[] {
  if (input.minPoints !== undefined && input.minPoints > 0) return [];
  const hits: UpstreamSearchHit[] = [];
  for (const c of state.commentsById.values()) {
    if (c.deleted || !matchesAuthor(c.by, input.author)) continue;
    if (cutoff !== null && c.time <= cutoff) continue;
    if (matchesText(c.rawText, input.q))
      hits.push(commentToSearchHit(c, state.storiesById));
  }
  return hits;
}

export function getFixtureFeedPage(
  state: FixtureState,
  kind: FeedKind,
  page: number,
  pageSize: number,
): UpstreamFeedPage {
  const safePage = Math.max(0, page);
  const safeSize = Math.max(1, Math.min(100, pageSize));
  const list = selectFeedStories(kind, state.stories);
  const start = safePage * safeSize;
  const end = start + safeSize;
  return {
    items: list.slice(start, end).map((s) => toUpstreamStory(s)),
    totalIds: list.length,
    page: safePage,
    hasMore: end < list.length,
  };
}

export function getFixtureTopStoryIds(
  state: FixtureState,
  limit: number,
): readonly number[] {
  return selectFeedStories("top", state.stories)
    .slice(0, Math.max(0, limit))
    .map((s) => s.base.id);
}

export function getFixtureStoriesByIds(
  state: FixtureState,
  ids: readonly number[],
): readonly UpstreamStory[] {
  const out: UpstreamStory[] = [];
  for (const id of ids) {
    const story = state.storiesById.get(id);
    if (story !== undefined) out.push(toUpstreamStory(story));
  }
  return out;
}

export function getFixtureItemDetail(
  state: FixtureState,
  itemId: number,
): UpstreamItemDetail | null {
  const story = state.storiesById.get(itemId);
  if (story !== undefined) {
    return {
      ...toUpstreamStory(story),
      parentId: null,
      storyId: null,
      storyTitle: null,
      comments: story.comments.map((c) => toUpstreamComment(c)),
      source: "fixture",
    };
  }
  const c = state.commentsById.get(itemId);
  if (c === undefined) return null;
  const parentStoryTitle = state.storiesById.get(c.storyId)?.base.title ?? null;
  return {
    id: c.id,
    title: parentStoryTitle ?? "",
    url: null,
    domain: null,
    by: c.by ?? "[deleted]",
    score: 0,
    descendants: c.children.length,
    time: c.time,
    itemType: "comment",
    parentId: c.parentId,
    storyId: c.storyId,
    storyTitle: parentStoryTitle,
    textBlocks: c.blocks,
    comments: c.children.map((child) => toUpstreamComment(child)),
    source: "fixture",
  };
}

export function getFixtureItemSummaries(
  state: FixtureState,
  ids: readonly number[],
): readonly UpstreamItemSummary[] {
  return ids.flatMap((id) => {
    const story = state.storiesById.get(id);
    if (story !== undefined) return summarizeHit(storyToSearchHit(story)) ?? [];
    const comment = state.commentsById.get(id);
    if (comment === undefined || comment.deleted) return [];
    return summarizeHit(commentToSearchHit(comment, state.storiesById)) ?? [];
  });
}

export function getFixtureUserProfile(
  state: FixtureState,
  username: string,
): UpstreamUserProfile | null {
  const seed = state.usersByName.get(username);
  const recentStories = state.stories
    .filter((s) => s.base.by === username)
    .map((s) => storyToSearchHit(s));
  const recentComments = [...state.commentsById.values()]
    .filter((c) => !c.deleted && c.by === username)
    .map((c) => commentToSearchHit(c, state.storiesById));
  if (
    seed === undefined &&
    recentStories.length === 0 &&
    recentComments.length === 0
  )
    return null;
  return {
    username,
    karma: seed?.[1] ?? 42,
    created: seed?.[2] ?? Math.floor(Date.now() / 1000) - 365 * SECONDS_PER_DAY,
    aboutBlocks: parseHnHtmlToBlocks(seed?.[3]),
    recentStories,
    recentComments,
  };
}

export function getFixtureUserActivityPage(
  state: FixtureState,
  username: string,
  kind: "story" | "comment",
  page: number,
): UpstreamSearchResult {
  const all =
    kind === "story"
      ? state.stories
          .filter((s) => s.base.by === username)
          .map((s) => storyToSearchHit(s))
      : [...state.commentsById.values()]
          .filter((c) => !c.deleted && c.by === username)
          .map((c) => commentToSearchHit(c, state.storiesById));
  all.sort((a, b) => b.time - a.time);
  const pageSize = 30;
  const safePage = Math.max(0, page);
  const start = safePage * pageSize;
  return {
    hits: all.slice(start, start + pageSize),
    nbHits: all.length,
    page: safePage,
    nbPages: Math.max(1, Math.ceil(all.length / pageSize)),
  };
}

export function searchFixtureItems(
  state: FixtureState,
  input: SearchQueryInput,
): UpstreamSearchResult {
  const cutoff =
    input.range === "all"
      ? null
      : Math.floor(Date.now() / 1000) -
        RANGE_DAYS[input.range] * SECONDS_PER_DAY;
  const hits: UpstreamSearchHit[] = [];
  if (input.type === "all" || input.type === "story")
    hits.push(...collectStoryHits(state.stories, input, cutoff));
  if (input.type === "all" || input.type === "comment")
    hits.push(...collectCommentHits(state, input, cutoff));
  hits.sort((a, b) =>
    input.sort === "date"
      ? b.time - a.time
      : (b.points ?? 0) - (a.points ?? 0) || b.time - a.time,
  );
  const start = input.page * PAGE_SIZE_SEARCH;
  return {
    hits: hits.slice(start, start + PAGE_SIZE_SEARCH),
    nbHits: hits.length,
    page: input.page,
    nbPages: Math.max(1, Math.ceil(hits.length / PAGE_SIZE_SEARCH)),
  };
}

export function getFixtureFrontPageByDate(
  state: FixtureState,
  dayIso: string,
  page: number,
): UpstreamFeedPage {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(dayIso.trim());
  if (match === null) {
    return {
      items: [],
      totalIds: 0,
      page,
      hasMore: false,
    };
  }
  const startSec = Math.floor(
    Date.UTC(
      Number.parseInt(match[1] ?? "", 10),
      Number.parseInt(match[2] ?? "", 10) - 1,
      Number.parseInt(match[3] ?? "", 10),
    ) / 1000,
  );
  const matched = state.stories
    .filter(
      (s) =>
        s.base.itemType !== "job" &&
        s.base.time >= startSec &&
        s.base.time < startSec + SECONDS_PER_DAY,
    )
    .map((s) => toUpstreamStory(s));
  const safePage = Math.max(0, page);
  const start = safePage * PAGE_SIZE_SEARCH;
  return {
    items: matched.slice(start, start + PAGE_SIZE_SEARCH),
    totalIds: matched.length,
    page: safePage,
    hasMore: start + PAGE_SIZE_SEARCH < matched.length,
  };
}

export function getFixtureTopStoriesByDay(
  state: FixtureState,
  dayIso: string,
  limit: number,
): readonly UpstreamStory[] {
  return state.stories
    .filter(
      (s) =>
        s.base.itemType !== "job" &&
        new Date(s.base.time * 1000).toISOString().startsWith(dayIso),
    )
    .toSorted((a, b) => b.base.score - a.base.score)
    .slice(0, limit)
    .map((s) => toUpstreamStory(s));
}
