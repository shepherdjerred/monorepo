import { richTextToPlain } from "@shepherdjerred/orange/shared/rich-text-plain.ts";
import type {
  UserReplyEntry,
  UserThreadEntry,
} from "@shepherdjerred/orange/shared/types.ts";
import type {
  HnUpstream,
  UpstreamComment,
  UpstreamItemDetail,
} from "@shepherdjerred/orange/server/hn-upstream/types.ts";
import {
  collectItemIds,
  collectItemUsernames,
  hydrateCommentList,
} from "@shepherdjerred/orange/server/hydration.ts";
import type { ViewerOverlay } from "@shepherdjerred/orange/server/store-types.ts";

const MAX_STORIES_TO_HYDRATE = 12;
const EXCERPT_MAX_CHARS = 180;

function trimExcerpt(raw: string): string {
  const flat = raw.replaceAll(/\s+/gu, " ").trim();
  return flat.length > EXCERPT_MAX_CHARS
    ? `${flat.slice(0, EXCERPT_MAX_CHARS).trimEnd()}…`
    : flat;
}

async function fetchStoriesByIds(
  upstream: HnUpstream,
  storyIds: readonly number[],
): Promise<readonly UpstreamItemDetail[]> {
  const unique = [...new Set(storyIds)].slice(0, MAX_STORIES_TO_HYDRATE);
  const settled = await Promise.all(
    unique.map(async (storyId) => {
      try {
        return await upstream.getItemDetail(storyId);
      } catch {
        return null;
      }
    }),
  );
  return settled.flatMap((detail) => (detail === null ? [] : [detail]));
}

function collectCommentsByAuthor(
  comments: readonly UpstreamComment[],
  authorLower: string,
  out: UpstreamComment[],
): void {
  for (const comment of comments) {
    if (!comment.deleted && comment.by?.toLowerCase() === authorLower) {
      out.push(comment);
    }
    collectCommentsByAuthor(comment.children, authorLower, out);
  }
}

type RawReplyMatch = {
  readonly reply: UpstreamComment;
  readonly parentId: number;
  readonly parentKind: "story" | "comment";
  readonly parentExcerpt: string;
  readonly story: UpstreamItemDetail;
};

function collectRepliesToAuthor(params: {
  readonly comments: readonly UpstreamComment[];
  readonly authorLower: string;
  readonly story: UpstreamItemDetail;
  readonly out: RawReplyMatch[];
  readonly parent?: UpstreamComment;
}): void {
  const { comments, authorLower, story, out, parent } = params;
  for (const comment of comments) {
    const replyAuthorLower = comment.by?.toLowerCase() ?? null;
    const isFromOther =
      !comment.deleted &&
      replyAuthorLower !== null &&
      replyAuthorLower !== authorLower;

    if (isFromOther) {
      if (parent === undefined && story.by.toLowerCase() === authorLower) {
        out.push({
          reply: comment,
          parentId: story.id,
          parentKind: "story",
          parentExcerpt: trimExcerpt(story.title),
          story,
        });
      } else if (
        parent !== undefined &&
        parent.by?.toLowerCase() === authorLower
      ) {
        out.push({
          reply: comment,
          parentId: parent.id,
          parentKind: "comment",
          parentExcerpt: trimExcerpt(richTextToPlain(parent.blocks)),
          story,
        });
      }
    }

    collectRepliesToAuthor({
      comments: comment.children,
      authorLower,
      story,
      out,
      parent: comment,
    });
  }
}

export async function loadUserThreads(input: {
  readonly upstream: HnUpstream;
  readonly username: string;
  readonly loadOverlay: (
    itemIds: readonly number[],
    usernames: readonly string[],
  ) => Promise<ViewerOverlay>;
}): Promise<readonly UserThreadEntry[]> {
  const activity = await input.upstream.getUserActivityPage(
    input.username,
    "comment",
    0,
  );
  const storyIds = activity.hits.flatMap((hit) =>
    hit.storyId === null ? [] : [hit.storyId],
  );
  const stories = await fetchStoriesByIds(input.upstream, storyIds);

  const authorLower = input.username.toLowerCase();
  const matched: {
    readonly comment: UpstreamComment;
    readonly story: UpstreamItemDetail;
  }[] = [];

  for (const story of stories) {
    const mine: UpstreamComment[] = [];
    collectCommentsByAuthor(story.comments, authorLower, mine);
    for (const comment of mine) {
      matched.push({ comment, story });
    }
  }

  matched.sort((a, b) => b.comment.time - a.comment.time);
  const itemIds = stories.flatMap((story) => collectItemIds(story));
  const usernames = stories.flatMap((story) => collectItemUsernames(story));
  const overlay = await input.loadOverlay(itemIds, usernames);

  return matched.flatMap(({ comment, story }) => {
    const [hydrated] = hydrateCommentList({
      comments: [comment],
      depth: 0,
      opLower: story.by.toLowerCase(),
      overlay,
      previousVisit: null,
      newCommentIds: [],
    });
    if (hydrated === undefined) return [];
    return [
      {
        comment: hydrated,
        storyId: story.id,
        storyTitle: story.title,
        parentId: comment.parentId,
      },
    ];
  });
}

export async function loadUserReplies(input: {
  readonly upstream: HnUpstream;
  readonly username: string;
  readonly loadOverlay: (
    itemIds: readonly number[],
    usernames: readonly string[],
  ) => Promise<ViewerOverlay>;
}): Promise<readonly UserReplyEntry[]> {
  const [commentsPage, storiesPage] = await Promise.all([
    input.upstream.getUserActivityPage(input.username, "comment", 0),
    input.upstream.getUserActivityPage(input.username, "story", 0),
  ]);
  const storyIds = [
    ...commentsPage.hits.flatMap((hit) =>
      hit.storyId === null ? [] : [hit.storyId],
    ),
    ...storiesPage.hits.map((hit) => hit.id),
  ];
  const stories = await fetchStoriesByIds(input.upstream, storyIds);

  const authorLower = input.username.toLowerCase();
  const rawReplies: RawReplyMatch[] = [];

  for (const story of stories) {
    collectRepliesToAuthor({
      comments: story.comments,
      authorLower,
      story,
      out: rawReplies,
    });
  }

  rawReplies.sort((a, b) => b.reply.time - a.reply.time);
  const itemIds = stories.flatMap((story) => collectItemIds(story));
  const usernames = stories.flatMap((story) => collectItemUsernames(story));
  const overlay = await input.loadOverlay(itemIds, usernames);

  return rawReplies.flatMap((entry) => {
    const [hydrated] = hydrateCommentList({
      comments: [entry.reply],
      depth: 0,
      opLower: entry.story.by.toLowerCase(),
      overlay,
      previousVisit: null,
      newCommentIds: [],
    });
    if (hydrated === undefined) return [];
    return [
      {
        reply: hydrated,
        storyId: entry.story.id,
        storyTitle: entry.story.title,
        parentId: entry.parentId,
        parentKind: entry.parentKind,
        parentExcerpt: entry.parentExcerpt,
      },
    ];
  });
}
