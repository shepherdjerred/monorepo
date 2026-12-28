import { z } from "zod";
import {
  loadStoryTopics,
  withStoryTopics,
} from "@shepherdjerred/orange/server/categorizer/story-topics.ts";
import {
  collectItemIds,
  collectItemUsernames,
  EMPTY_VIEWER_OVERLAY,
  hydrateChronoStories,
  hydrateItemDetail,
  hydrateSearchHits,
  hydrateStories,
  shouldDimMuted,
} from "@shepherdjerred/orange/server/hydration.ts";
import { loadChronoPage } from "@shepherdjerred/orange/server/chrono/selection.ts";
import {
  loadUserReplies,
  loadUserThreads,
} from "@shepherdjerred/orange/server/users/user-threads.ts";
import type { ViewerOverlay } from "@shepherdjerred/orange/server/store-types.ts";
import {
  ChronoFilterSchema,
  FeedKindSchema,
  SearchQueryInputSchema,
  type StoryDetail,
  type UserActivityPage,
  type UserProfile,
  type UserReplyEntry,
  type UserThreadEntry,
} from "@shepherdjerred/orange/shared/types.ts";
import {
  publicProcedure,
  trpc,
  type HnTrpcContext,
  type HnTrpcDeps,
} from "./context.ts";

const FEED_PAGE_SIZE = 30;

async function loadOverlay(
  deps: HnTrpcDeps,
  ctx: HnTrpcContext,
  itemIds: readonly number[],
  usernames: readonly string[],
): Promise<ViewerOverlay> {
  if (ctx.viewer === null) return EMPTY_VIEWER_OVERLAY;
  return deps.store.getViewerOverlay(ctx.viewer.account.id, itemIds, usernames);
}

async function addTopics<T extends { readonly id: number }>(
  deps: HnTrpcDeps,
  ctx: HnTrpcContext,
  items: readonly T[],
) {
  const topics = await loadStoryTopics(deps.store, {
    accountId: ctx.viewer?.account.id ?? null,
    itemIds: items.map((item) => item.id),
    includeScores: await deps.behavior.categorizationEnabled(),
  });
  return withStoryTopics(items, topics);
}

async function hydrateFeedPageStories(
  deps: HnTrpcDeps,
  ctx: Parameters<typeof loadOverlay>[1],
  stories: readonly Parameters<typeof hydrateStories>[0][number][],
  page: number,
) {
  const itemIds = stories.map((story) => story.id);
  const usernames = stories.map((story) => story.by);
  const [overlay, bestRanks] = await Promise.all([
    loadOverlay(deps, ctx, itemIds, usernames),
    deps.store.getBestRanksByIds(itemIds),
  ]);
  return addTopics(
    deps,
    ctx,
    hydrateStories(stories, overlay, (page - 1) * FEED_PAGE_SIZE, {
      bestRanks,
      dimMutedSubmissions: shouldDimMuted(ctx.viewer?.account ?? null),
    }),
  );
}

function createUsersRouter(deps: HnTrpcDeps) {
  return trpc.router({
    profile: publicProcedure
      .input(z.object({ username: z.string().trim().min(1).max(64) }))
      .query(async ({ ctx, input }): Promise<UserProfile | null> => {
        const profile = await deps.upstream.getUserProfile(input.username);
        if (profile === null) return null;
        const usernames = [
          profile.username,
          ...profile.recentStories.map((hit) => hit.by),
          ...profile.recentComments.map((hit) => hit.by),
        ];
        const overlay = await loadOverlay(deps, ctx, [], usernames);
        return {
          username: profile.username,
          karma: profile.karma,
          created: profile.created,
          aboutBlocks: profile.aboutBlocks,
          note:
            overlay.notesByUsernameLower.get(profile.username.toLowerCase()) ??
            null,
          recentStories: hydrateSearchHits(profile.recentStories, overlay),
          recentComments: hydrateSearchHits(profile.recentComments, overlay),
        };
      }),

    activity: publicProcedure
      .input(
        z.object({
          username: z.string().trim().min(1).max(64),
          kind: z.enum(["story", "comment"]),
          page: z.number().int().min(0).max(50).default(0),
        }),
      )
      .query(async ({ ctx, input }): Promise<UserActivityPage> => {
        const result = await deps.upstream.getUserActivityPage(
          input.username,
          input.kind,
          input.page,
        );
        const overlay = await loadOverlay(
          deps,
          ctx,
          [],
          result.hits.map((hit) => hit.by),
        );
        return {
          hits: hydrateSearchHits(result.hits, overlay),
          page: result.page,
          nbPages: result.nbPages,
          nbHits: result.nbHits,
        };
      }),

    threads: publicProcedure
      .input(z.object({ username: z.string().trim().min(1).max(64) }))
      .query(async ({ ctx, input }): Promise<readonly UserThreadEntry[]> =>
        loadUserThreads({
          upstream: deps.upstream,
          username: input.username,
          loadOverlay: (itemIds, usernames) =>
            loadOverlay(deps, ctx, itemIds, usernames),
        }),
      ),

    replies: publicProcedure
      .input(z.object({ username: z.string().trim().min(1).max(64) }))
      .query(async ({ ctx, input }): Promise<readonly UserReplyEntry[]> =>
        loadUserReplies({
          upstream: deps.upstream,
          username: input.username,
          loadOverlay: (itemIds, usernames) =>
            loadOverlay(deps, ctx, itemIds, usernames),
        }),
      ),
  });
}

export function createContentRouters(deps: HnTrpcDeps) {
  const feeds = trpc.router({
    list: publicProcedure
      .input(
        z.object({
          kind: FeedKindSchema,
          page: z.number().int().min(1).max(20).default(1),
        }),
      )
      .query(async ({ ctx, input }) => {
        const feed = await deps.upstream.getFeedPage(
          input.kind,
          input.page - 1,
          FEED_PAGE_SIZE,
        );
        const items = await hydrateFeedPageStories(
          deps,
          ctx,
          feed.items,
          input.page,
        );
        return {
          items,
          page: input.page,
          hasMore: feed.hasMore,
          totalIds: feed.totalIds,
        };
      }),

    chrono: publicProcedure
      .input(
        z.object({
          filter: ChronoFilterSchema,
          cursor: z.iso.date().nullish(),
          timeZone: z.string().max(64).optional(),
        }),
      )
      .query(async ({ ctx, input }) => {
        const page = await loadChronoPage(deps.store, {
          filter: input.filter,
          beforeDay: input.cursor ?? null,
          timeZone: input.timeZone,
        });
        const rows = page.days.flatMap((day) => day.stories);
        const overlay = await loadOverlay(
          deps,
          ctx,
          rows.map((row) => row.itemId),
          rows.map((row) => row.by),
        );
        const items = await addTopics(
          deps,
          ctx,
          hydrateChronoStories(
            rows,
            overlay,
            shouldDimMuted(ctx.viewer?.account ?? null),
          ),
        );
        let start = 0;
        const days = page.days.map(({ day, stories }) => {
          const end = start + stories.length;
          const dayItems = items.slice(start, end);
          start = end;
          return { day, items: dayItems };
        });
        return { days, nextBeforeDay: page.nextBeforeDay };
      }),

    frontByDate: publicProcedure
      .input(
        z.object({
          day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u),
          page: z.number().int().min(1).max(10).default(1),
        }),
      )
      .query(async ({ ctx, input }) => {
        const feed = await deps.upstream.getFrontPageByDate(
          input.day,
          input.page - 1,
        );
        const items = await hydrateFeedPageStories(
          deps,
          ctx,
          feed.items,
          input.page,
        );
        return {
          items,
          day: input.day,
          page: input.page,
          hasMore: feed.hasMore,
        };
      }),
  });

  const items = trpc.router({
    detail: publicProcedure
      .input(z.object({ id: z.number().int().positive() }))
      .query(async ({ ctx, input }): Promise<StoryDetail | null> => {
        const detail = await deps.upstream.getItemDetail(input.id);
        if (detail === null) return null;
        const overlay = await loadOverlay(
          deps,
          ctx,
          collectItemIds(detail),
          collectItemUsernames(detail),
        );
        const previousVisit = overlay.visitsByItemId.get(detail.id) ?? null;
        const topics = await loadStoryTopics(deps.store, {
          accountId: ctx.viewer?.account.id ?? null,
          itemIds: [detail.id],
          includeScores: await deps.behavior.categorizationEnabled(),
          minProbability: 0,
        });
        return {
          ...hydrateItemDetail(detail, overlay, previousVisit),
          ...topics.get(detail.id),
        };
      }),

    markVisited: publicProcedure
      .input(
        z.object({
          id: z.number().int().positive(),
          commentCount: z.number().int().nonnegative(),
          maxSeenCommentId: z.number().int().nonnegative(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        if (ctx.viewer !== null) {
          await deps.store.upsertStoryVisit(
            ctx.viewer.account.id,
            input.id,
            input.commentCount,
            input.maxSeenCommentId,
          );
        }
        return { ok: true as const };
      }),
  });

  const users = createUsersRouter(deps);

  const search = trpc.router({
    query: publicProcedure
      .input(SearchQueryInputSchema)
      .query(async ({ ctx, input }) => {
        const result = await deps.upstream.search(input);
        const overlay = await loadOverlay(
          deps,
          ctx,
          [],
          result.hits.map((hit) => hit.by),
        );
        return {
          hits: hydrateSearchHits(result.hits, overlay),
          nbHits: result.nbHits,
          page: result.page,
          nbPages: result.nbPages,
        };
      }),
  });

  return { feeds, items, users, search };
}
