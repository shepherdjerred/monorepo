import { extractDomain } from "@shepherdjerred/orange/shared/links.ts";
import {
  getFixtureFeedPage,
  getFixtureFrontPageByDate,
  getFixtureItemDetail,
  getFixtureStoriesByIds,
  getFixtureTopStoriesByDay,
  getFixtureTopStoryIds,
  getFixtureItemSummaries,
  getFixtureUserActivityPage,
  getFixtureUserProfile,
  searchFixtureItems,
  SECONDS_PER_DAY,
  type FixtureState,
} from "./fixture-ops.ts";
import {
  COMMENT_SEEDS,
  SEED_USERS,
  STORY_SEEDS,
  computeSeedTimestamp,
  type MutableComment,
  type MutableStory,
  type SeedUser,
} from "./fixture-seeds.ts";
import { parseHnHtmlToBlocks } from "./rich-text.ts";
import type { HnUpstream } from "./types.ts";

export type FixtureHnUpstream = HnUpstream & {
  readonly addComment: (
    parentId: number,
    author: string,
    text: string,
  ) => number;
  readonly addStory: (
    author: string,
    title: string,
    url?: string,
    text?: string,
  ) => number;
  readonly editComment: (itemId: number, text: string) => void;
  readonly deleteComment: (itemId: number) => void;
  readonly reset: () => void;
};

const INITIAL_NEXT_ID = 40_009_000;

function textToHtml(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length === 0) return "";
  if (trimmed.startsWith("<p>") || trimmed.includes("<pre>")) return trimmed;
  return trimmed
    .split(/\n{2,}/u)
    .map((part) => `<p>${part.replaceAll("\n", "<br>")}</p>`)
    .join("");
}

function buildInitialState(): FixtureState {
  const nowSec = Math.floor(Date.now() / 1000);
  const todayStartSec = Math.floor(nowSec / SECONDS_PER_DAY) * SECONDS_PER_DAY;
  const stories: MutableStory[] = [];
  const storiesById = new Map<number, MutableStory>();
  const commentsById = new Map<number, MutableComment>();
  const usersByName = new Map<string, SeedUser>(
    SEED_USERS.map((u) => [u[0], u]),
  );

  for (const [
    id,
    title,
    url,
    by,
    score,
    dayOffset,
    slotIndex,
    itemType,
    textHtml,
  ] of STORY_SEEDS) {
    const story: MutableStory = {
      base: {
        id,
        title,
        url,
        domain: extractDomain(url),
        by,
        score,
        time: computeSeedTimestamp(nowSec, todayStartSec, dayOffset, slotIndex),
        itemType: itemType ?? "story",
        dead: false,
        textBlocks: parseHnHtmlToBlocks(textHtml),
      },
      descendants: 0,
      rawText: textHtml ?? "",
      comments: [],
    };
    stories.push(story);
    storiesById.set(id, story);
  }

  const maxSeedOffset = 1020;
  for (const [id, parentId, storyId, by, offsetSec, html] of COMMENT_SEEDS) {
    const story = storiesById.get(storyId);
    if (story === undefined) continue;
    const available = Math.max(0, nowSec - 5 - story.base.time);
    const scaledOffset =
      available >= maxSeedOffset
        ? offsetSec
        : Math.floor((offsetSec / maxSeedOffset) * available);
    const comment: MutableComment = {
      id,
      parentId,
      storyId,
      by,
      time: Math.min(nowSec - 2, story.base.time + scaledOffset),
      blocks: parseHnHtmlToBlocks(html),
      rawText: html,
      deleted: false,
      dead: false,
      children: [],
    };
    commentsById.set(id, comment);
    if (parentId === storyId) story.comments.push(comment);
    else commentsById.get(parentId)?.children.push(comment);
    story.descendants += 1;
  }

  return {
    stories,
    storiesById,
    commentsById,
    usersByName,
    nextId: INITIAL_NEXT_ID,
  };
}

function addFixtureComment(
  state: FixtureState,
  parentId: number,
  author: string,
  text: string,
): number {
  const parentStory = state.storiesById.get(parentId);
  const parentComment = state.commentsById.get(parentId);
  const story =
    parentStory ??
    (parentComment === undefined
      ? undefined
      : state.storiesById.get(parentComment.storyId));
  if (story === undefined)
    throw new Error(`Parent item ${String(parentId)} not found`);
  const id = state.nextId;
  state.nextId += 1;
  const comment: MutableComment = {
    id,
    parentId,
    storyId: story.base.id,
    by: author,
    time: Math.floor(Date.now() / 1000),
    blocks: parseHnHtmlToBlocks(textToHtml(text)),
    rawText: text,
    deleted: false,
    dead: false,
    children: [],
  };
  state.commentsById.set(id, comment);
  if (parentStory !== undefined) parentStory.comments.push(comment);
  else if (parentComment !== undefined) parentComment.children.push(comment);
  story.descendants += 1;
  return id;
}

function addFixtureStory(
  state: FixtureState,
  input: {
    readonly author: string;
    readonly title: string;
    readonly url?: string | undefined;
    readonly text?: string | undefined;
  },
): number {
  const id = state.nextId;
  state.nextId += 1;
  const normalizedUrl =
    input.url !== undefined && input.url.length > 0 ? input.url : null;
  const story: MutableStory = {
    base: {
      id,
      title: input.title,
      url: normalizedUrl,
      domain: extractDomain(normalizedUrl),
      by: input.author,
      score: 1,
      time: Math.floor(Date.now() / 1000),
      itemType: "story",
      dead: false,
      textBlocks: parseHnHtmlToBlocks(
        input.text === undefined ? "" : textToHtml(input.text),
      ),
    },
    descendants: 0,
    rawText: input.text ?? "",
    comments: [],
  };
  state.stories.unshift(story);
  state.storiesById.set(id, story);
  return id;
}

function editFixtureComment(
  state: FixtureState,
  itemId: number,
  text: string,
): void {
  const comment = state.commentsById.get(itemId);
  if (comment === undefined)
    throw new Error(`Comment ${String(itemId)} not found`);
  comment.rawText = text;
  comment.blocks = parseHnHtmlToBlocks(textToHtml(text));
}

function deleteFixtureComment(state: FixtureState, itemId: number): void {
  const comment = state.commentsById.get(itemId);
  if (comment === undefined)
    throw new Error(`Comment ${String(itemId)} not found`);
  comment.deleted = true;
  comment.by = null;
  comment.blocks = [];
  comment.rawText = "";
}

function noopInvalidate(_itemId: number): void {
  // Fixture state is always live in memory.
}

export function createFixtureHnUpstream(): FixtureHnUpstream {
  let state = buildInitialState();

  return {
    addComment: (parentId, author, text) =>
      addFixtureComment(state, parentId, author, text),
    addStory: (author, title, url, text) =>
      addFixtureStory(state, { author, title, url, text }),
    editComment: (itemId, text) => {
      editFixtureComment(state, itemId, text);
    },
    deleteComment: (itemId) => {
      deleteFixtureComment(state, itemId);
    },
    getFeedPage: (kind, page, pageSize) =>
      Promise.resolve(getFixtureFeedPage(state, kind, page, pageSize)),
    getTopStoryIds: (limit) =>
      Promise.resolve(getFixtureTopStoryIds(state, limit)),
    getStoriesByIds: (ids) =>
      Promise.resolve(getFixtureStoriesByIds(state, ids)),
    getItemDetail: (itemId) =>
      Promise.resolve(getFixtureItemDetail(state, itemId)),
    getItemSummaries: (ids) =>
      Promise.resolve(getFixtureItemSummaries(state, ids)),
    getUserProfile: (username) =>
      Promise.resolve(getFixtureUserProfile(state, username)),
    getUserActivityPage: (username, kind, page) =>
      Promise.resolve(getFixtureUserActivityPage(state, username, kind, page)),
    search: (input) => Promise.resolve(searchFixtureItems(state, input)),
    getFrontPageByDate: (dayIso, page) =>
      Promise.resolve(getFixtureFrontPageByDate(state, dayIso, page)),
    getTopStoriesByDay: (dayIso, limit) =>
      Promise.resolve(getFixtureTopStoriesByDay(state, dayIso, limit)),
    refreshItemCache: () => Promise.resolve(),
    invalidateItemCache: noopInvalidate,
    reset() {
      state = buildInitialState();
    },
  };
}
