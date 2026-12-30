import type {
  CreateUserFeedBody,
  DeletedResponse,
  EntriesListInput,
  EntriesResponse,
  FeedIdResponse,
  FeedsListResponse,
  MarkAllReadBody,
  PollRunSummary,
  RetentionRunInput,
  RetentionRunResult,
  SummaryResponse,
  UpdateEntriesStateBody,
  UpdatedCountResponse,
  UpdateUserFeedBody,
} from "@shepherdjerred/feeds/shared/contract.ts";
import { reportRepeatingFailure } from "@shepherdjerred/console-server";
import type { FeedsMetrics } from "./metrics.ts";
import { redactUrlForDisplay } from "./ssrf.ts";
import type {
  FeedsPoller,
  FeedsRepository,
  StoreMutationFailure,
} from "./types.ts";

export type FeedsServiceResult<T> =
  | { readonly ok: true; readonly data: T }
  | StoreMutationFailure;

export type FeedsService = {
  readonly summary: () => Promise<SummaryResponse>;
  readonly entries: (input: EntriesListInput) => Promise<EntriesResponse>;
  readonly updateEntriesState: (
    body: UpdateEntriesStateBody,
  ) => Promise<UpdatedCountResponse>;
  readonly markAllRead: (
    body: MarkAllReadBody,
  ) => Promise<UpdatedCountResponse>;
  readonly refreshConsole: () => Promise<PollRunSummary>;
  readonly refreshInternal: () => Promise<PollRunSummary>;
  readonly listFeeds: () => Promise<FeedsListResponse>;
  readonly createUserFeed: (
    body: CreateUserFeedBody,
  ) => Promise<FeedsServiceResult<FeedIdResponse>>;
  readonly updateUserFeed: (
    id: number,
    body: UpdateUserFeedBody,
  ) => Promise<FeedsServiceResult<FeedIdResponse>>;
  readonly deleteUserFeed: (
    id: number,
  ) => Promise<FeedsServiceResult<DeletedResponse>>;
  readonly runRetention: (
    input: RetentionRunInput,
  ) => Promise<RetentionRunResult>;
};

async function backgroundRefreshFeed(
  poller: FeedsPoller,
  feedId: number,
): Promise<void> {
  try {
    await poller.refreshFeed(feedId);
  } catch (error) {
    // The poller records an unreachable feed on its row; this is our failure.
    reportRepeatingFailure("feeds_background_refresh_failed", error, {
      operation: "background-refresh",
      feedId,
    });
  }
}

/**
 * Shared Feeds console and internal operations called identically by both the
 * tRPC router and the compatibility REST endpoints.
 */
export function createFeedsService(deps: {
  readonly store: FeedsRepository;
  readonly poller: FeedsPoller;
  readonly metrics: FeedsMetrics;
  readonly nowSeconds?: (() => number) | undefined;
}): FeedsService {
  const { store, poller, metrics } = deps;
  const getNowSeconds =
    deps.nowSeconds ?? (() => Math.floor(Date.now() / 1000));

  return {
    summary: () => store.summary(),
    entries: (input) =>
      store.queryEntries({
        view: input.view,
        ...(input.category === undefined ? {} : { category: input.category }),
        ...(input.feedId === undefined ? {} : { feedId: input.feedId }),
        ...(input.q === undefined ? {} : { q: input.q }),
        ...(input.cursor === undefined || input.cursor === null
          ? {}
          : { cursor: input.cursor }),
        ...(input.limit === undefined ? {} : { limit: input.limit }),
      }),
    updateEntriesState: async (body) => ({
      updated: await store.updateEntriesState(body),
    }),
    markAllRead: async (body) => ({
      updated: await store.markAllRead(body),
    }),
    refreshConsole: async () => {
      const result = await poller.refreshAll({ force: true });
      metrics.recordPollRun(result);
      return result;
    },
    refreshInternal: async () => {
      const result = await poller.refreshAll();
      metrics.recordPollRun(result);
      return result;
    },
    listFeeds: () => store.listFeedsHealth(redactUrlForDisplay),
    createUserFeed: async (body) => {
      if (body.title === undefined) {
        const discovered = await poller.discoverAndSubscribe({
          url: body.url,
          category: body.category,
        });
        if (!discovered.ok) return discovered;
        if (
          body.hidden ||
          body.autoRead !== undefined ||
          body.htmlUrl !== undefined
        ) {
          const patched = await store.updateUserFeed(discovered.feed.id, {
            hidden: body.hidden,
            ...(body.autoRead === undefined ? {} : { autoRead: body.autoRead }),
            ...(body.htmlUrl === undefined ? {} : { htmlUrl: body.htmlUrl }),
          });
          if (!patched.ok) return patched;
        }
        return { ok: true, data: { id: discovered.feed.id } };
      }
      const created = await store.createUserFeed(body);
      if (!created.ok) return created;
      void backgroundRefreshFeed(poller, created.feed.id);
      return { ok: true, data: { id: created.feed.id } };
    },
    updateUserFeed: async (id, body) => {
      const updated = await store.updateUserFeed(id, body);
      return updated.ok ? { ok: true, data: { id: updated.feed.id } } : updated;
    },
    deleteUserFeed: async (id) => {
      const deleted = await store.deleteUserFeed(id);
      return deleted.ok ? { ok: true, data: { deleted: true } } : deleted;
    },
    runRetention: (input) =>
      store.runEntryRetention({
        dryRun: input.dryRun,
        retentionDays: input.retentionDays,
        batchSize: input.batchSize,
        keepLatestPerFeed: input.keepLatestPerFeed,
        excludeIds: input.excludeIds,
        nowSeconds: getNowSeconds(),
      }),
  };
}
