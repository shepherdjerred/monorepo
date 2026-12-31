import type { DiscordGuildId, QueueType } from "@scout-for-lol/data";
import { Loaded } from "@shepherdjerred/loaded";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { analyticsMeta, track } from "#src/lib/analytics.ts";
import { STALE_TIME_SLOW_LIST } from "#src/lib/query/stale-times.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";
import {
  muteResultOutcome,
  removeResultOutcome,
} from "#src/lib/subscription-result-messages.ts";

const ARAM_EXCLUDED_QUEUES: readonly QueueType[] = [
  "aram",
  "aram clash",
  "aram mayhem",
  "classic aram mayhem",
];

function excludeAramMessage(result: {
  updatedCount: number;
  unchangedCount: number;
  skippedCount: number;
}): string {
  const notes: string[] = [];
  if (result.unchangedCount > 0) {
    notes.push(`${result.unchangedCount.toString()} already excluded ARAM`);
  }
  if (result.skippedCount > 0) {
    notes.push(`${result.skippedCount.toString()} ARAM-only kept as-is`);
  }
  const suffix = notes.length > 0 ? ` (${notes.join(", ")})` : "";
  return `Excluded ARAM on ${result.updatedCount.toString()} subscription${result.updatedCount === 1 ? "" : "s"}${suffix}.`;
}

/** Everything that changes when a server's subscriptions do. */
export function useInvalidateSubscriptions() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  return () => {
    // pathKey matches both the plain and infinite query caches.
    for (const queryKey of [
      trpc.subscription.list.pathKey(),
      trpc.subscription.permissionErrors.pathKey(),
      trpc.subscription.listAuditLog.pathKey(),
      trpc.player.getPlayer.pathKey(),
      trpc.player.listPlayers.pathKey(),
    ]) {
      void queryClient.invalidateQueries({ queryKey });
    }
  };
}

/**
 * A server's channels, subscriptions and posting failures. The list is paged,
 * and grouping by channel needs all of it, so the pages are read to the end;
 * `complete` says when counts can be trusted.
 */
export function useGuildSubscriptions(guildId: DiscordGuildId, enabled = true) {
  const trpc = useTRPC();
  const options = trpc.subscription.list.infiniteQueryOptions(
    { guildId, limit: 100 },
    { enabled, getNextPageParam: (lastPage) => lastPage.nextCursor },
  );
  const query = useInfiniteQuery(options);
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError } = query;
  const { fetchNextPage } = query;
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage && !isFetchNextPageError) {
      void fetchNextPage();
    }
  }, [hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);

  const channelsQuery = useQuery(
    trpc.guild.listChannels.queryOptions(
      { guildId },
      { staleTime: STALE_TIME_SLOW_LIST },
    ),
  );
  const errorsQuery = useQuery(
    trpc.subscription.permissionErrors.queryOptions({ guildId }, { enabled }),
  );
  return {
    query,
    subscriptions: Loaded.map(Loaded.fromQuery(query), (data) =>
      data.pages.flatMap((page) => page.items),
    ),
    complete: query.data !== undefined && !hasNextPage,
    channelsQuery,
    channels: Loaded.getOrElse(Loaded.fromQuery(channelsQuery), []),
    permissionErrors: Loaded.getOrElse(Loaded.fromQuery(errorsQuery), []),
  };
}

/** What the last change did, said once, wherever on the page it was made. */
export function useChangeNotice() {
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  return {
    message,
    error,
    done: (next: string) => {
      setMessage(next);
      setError(null);
    },
    failed: (next: string) => {
      setError(next);
      setMessage(null);
    },
  };
}

export type ChangeNoticeState = ReturnType<typeof useChangeNotice>;

/** Mute, remove and "no ARAM" for a server's subscriptions. */
export function useSubscriptionActions(
  guildId: DiscordGuildId,
  notice: ChangeNoticeState,
) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const invalidate = useInvalidateSubscriptions();
  const listKey = trpc.subscription.list.infiniteQueryOptions(
    { guildId, limit: 100 },
    { getNextPageParam: (lastPage) => lastPage.nextCursor },
  ).queryKey;
  const excludeAram = useMutation(
    trpc.subscription.excludeQueues.mutationOptions({
      meta: analyticsMeta("subscription_channel_filters_set"),
      onSuccess: (result) => {
        notice.done(excludeAramMessage(result));
        invalidate();
      },
      onError: (err) => {
        notice.failed(err.message);
      },
    }),
  );
  const remove = useMutation(
    trpc.subscription.remove.mutationOptions({
      meta: analyticsMeta("subscription_removed"),
      onSuccess: (result) => {
        const outcome = removeResultOutcome(result);
        if (outcome.ok) {
          notice.done(outcome.message);
          invalidate();
          return;
        }
        notice.failed(outcome.message);
      },
      onError: (err) => {
        notice.failed(err.message);
      },
    }),
  );
  const mute = useMutation(
    trpc.subscription.setMuted.mutationOptions({
      // Shown at once, and put back if the server says no.
      onMutate: async (variables) => {
        await queryClient.cancelQueries({ queryKey: listKey });
        const previous = queryClient.getQueryData(listKey);
        queryClient.setQueryData(listKey, (data) =>
          data === undefined
            ? data
            : {
                ...data,
                pages: data.pages.map((page) => ({
                  ...page,
                  items: page.items.map((item) =>
                    item.player.alias === variables.alias &&
                    item.channelId === variables.channelId
                      ? { ...item, isMuted: variables.isMuted }
                      : item,
                  ),
                })),
              },
        );
        return { previous };
      },
      onSuccess: (result, variables, context) => {
        if (result.kind !== "updated" && context.previous !== undefined) {
          queryClient.setQueryData(listKey, context.previous);
        }
        const outcome = muteResultOutcome(result, variables.isMuted);
        if (outcome.ok) {
          track(
            variables.isMuted ? "subscription_muted" : "subscription_unmuted",
          );
          notice.done(outcome.message);
          return;
        }
        notice.failed(outcome.message);
      },
      onError: (err, _variables, context) => {
        if (context?.previous !== undefined) {
          queryClient.setQueryData(listKey, context.previous);
        }
        notice.failed(err.message);
      },
      onSettled: invalidate,
    }),
  );
  return {
    excludeAram: {
      pending: excludeAram.isPending,
      run: () => {
        excludeAram.mutate({
          guildId,
          excludedQueues: [...ARAM_EXCLUDED_QUEUES],
        });
      },
    },
    remove,
    mute,
  };
}
