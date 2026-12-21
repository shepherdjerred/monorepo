import { useRouteGuildId } from "#src/lib/routes/route-params.ts";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { StaleState } from "@scout-for-lol/design-system/domain/states";
import { useState } from "react";
import { Link } from "react-router";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import type { QueueType } from "@scout-for-lol/data";

import { useTRPC } from "#src/lib/query/trpc.ts";
import { analyticsMeta, track } from "#src/lib/analytics.ts";
import { usePermissions } from "#src/hooks/use-permissions.ts";
import { AddSubscriptionDialogFromQuery } from "#src/components/subscription/add-subscription-dialog.tsx";
import {
  SubscriptionChannelDialog,
  type SubscriptionChannelAction,
} from "#src/components/subscription/subscription-channel-dialog.tsx";
import {
  SubscriptionFilterDialog,
  type SubscriptionFilterAction,
} from "#src/components/subscription/subscription-filter-dialog.tsx";
import {
  SubscriptionPermissionErrorsBanner,
  SubscriptionsTable,
} from "#src/components/subscription/subscriptions-table.tsx";
import {
  muteResultOutcome,
  removeResultOutcome,
} from "#src/lib/subscription-result-messages.ts";
import { Button } from "@scout-for-lol/design-system/components/button";
import { LoadMore } from "#src/components/chrome/load-more.tsx";
import { ErrorPanel } from "#src/components/chrome/route-error-panel.tsx";
import { STALE_TIME_SLOW_LIST } from "#src/lib/query/stale-times.ts";

const ARAM_EXCLUDED_QUEUES: readonly QueueType[] = [
  "aram",
  "aram clash",
  "aram mayhem",
  "classic aram mayhem",
];

function formatExcludeAramMessage(result: {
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

function NoSubscriptions() {
  return (
    <p className="text-sm text-scout-subtle">
      No subscriptions yet — click &quot;Add subscription&quot;, or follow the{" "}
      <Link to="/welcome" className="underline">
        setup guide
      </Link>
      .
    </p>
  );
}

export function GuildSubscriptions() {
  const guildId = useRouteGuildId();
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { perms } = usePermissions(guildId);
  const canCreate = perms.can("subscriptions", "create");
  const canUpdate = perms.can("subscriptions", "update");
  const canDelete = perms.can("subscriptions", "delete");
  const [isAddOpen, setAddOpen] = useState(false);
  const [channelAction, setChannelAction] =
    useState<SubscriptionChannelAction | null>(null);
  const [filterAction, setFilterAction] =
    useState<SubscriptionFilterAction | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const safeGuildId = guildId ?? "";
  // pathKey matches both the regular and infinite query caches for this
  // procedure, so invalidation refreshes the paginated list.
  const subsKey = trpc.subscription.list.pathKey();
  const permissionErrorsKey = trpc.subscription.permissionErrors.pathKey();
  const invalidatePlayerSurfaces = () => {
    void queryClient.invalidateQueries({
      queryKey: trpc.player.getPlayer.pathKey(),
    });
    void queryClient.invalidateQueries({
      queryKey: trpc.player.listPlayers.pathKey(),
    });
  };
  const subsOptions = trpc.subscription.list.infiniteQueryOptions(
    { guildId: safeGuildId, limit: 50 },
    {
      enabled: guildId !== undefined,
      getNextPageParam: (lastPage) => lastPage.nextCursor,
    },
  );
  const subsQuery = useInfiniteQuery(subsOptions);
  const subsValue = Loaded.map(Loaded.fromQuery(subsQuery), (data) =>
    data.pages.flatMap((page) => page.items),
  );
  const loadedSubscriptions = Loaded.getOrElse(subsValue, []);
  const hasSubscriptions = loadedSubscriptions.length > 0;
  const sourceChannelIds = [
    ...new Set(loadedSubscriptions.map((sub) => sub.channelId)),
  ];

  const channelsQuery = useQuery(
    trpc.guild.listChannels.queryOptions(
      { guildId: safeGuildId },
      { enabled: guildId !== undefined, staleTime: STALE_TIME_SLOW_LIST },
    ),
  );
  const channels = Loaded.getOrElse(Loaded.fromQuery(channelsQuery), []);

  const permissionErrorsQuery = useQuery(
    trpc.subscription.permissionErrors.queryOptions(
      { guildId: safeGuildId },
      { enabled: guildId !== undefined },
    ),
  );
  const permissionErrors = Loaded.getOrElse(
    Loaded.fromQuery(permissionErrorsQuery),
    [],
  );

  const excludeAramMutation = useMutation(
    trpc.subscription.excludeQueues.mutationOptions({
      meta: analyticsMeta("subscription_channel_filters_set"),
      onSuccess: (result) => {
        if (result.kind === "updated") {
          setMessage(formatExcludeAramMessage(result));
          setError(null);
          void queryClient.invalidateQueries({ queryKey: subsKey });
          invalidatePlayerSurfaces();
          return;
        }
        setError(result.message);
      },
      onError: (err) => {
        setError(err.message);
      },
    }),
  );

  const removeMutation = useMutation(
    trpc.subscription.remove.mutationOptions({
      meta: analyticsMeta("subscription_removed"),
      onSuccess: (result) => {
        const outcome = removeResultOutcome(result);
        if (outcome.ok) {
          setMessage(outcome.message);
          setError(null);
          void queryClient.invalidateQueries({ queryKey: subsKey });
          invalidatePlayerSurfaces();
          return;
        }
        setError(outcome.message);
      },
      onError: (err) => {
        setError(err.message);
      },
    }),
  );

  const muteMutation = useMutation(
    trpc.subscription.setMuted.mutationOptions({
      onMutate: async (variables) => {
        await queryClient.cancelQueries({ queryKey: subsKey });
        const previous = queryClient.getQueryData(subsOptions.queryKey);
        queryClient.setQueryData(subsOptions.queryKey, (data) =>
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
          queryClient.setQueryData(subsOptions.queryKey, context.previous);
        }
        const outcome = muteResultOutcome(result, variables.isMuted);
        if (outcome.ok) {
          track(
            variables.isMuted ? "subscription_muted" : "subscription_unmuted",
          );
          setMessage(outcome.message);
          setError(null);
          return;
        }
        setError(outcome.message);
      },
      onError: (err, _variables, context) => {
        if (context?.previous !== undefined) {
          queryClient.setQueryData(subsOptions.queryKey, context.previous);
        }
        setError(err.message);
      },
      onSettled: () => {
        void queryClient.invalidateQueries({ queryKey: subsKey });
        invalidatePlayerSurfaces();
      },
    }),
  );

  if (guildId === undefined) {
    return (
      <div>
        <p className="text-sm text-scout-danger">Missing guild id</p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-xl font-semibold tracking-tight">Subscriptions</h2>
        <div className="flex flex-wrap items-center gap-2">
          {canUpdate && hasSubscriptions && (
            <>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={excludeAramMutation.isPending}
                onClick={() => {
                  excludeAramMutation.mutate({
                    guildId,
                    excludedQueues: [...ARAM_EXCLUDED_QUEUES],
                  });
                }}
              >
                {excludeAramMutation.isPending
                  ? "Updating…"
                  : "Exclude ARAM for all"}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                aria-haspopup="dialog"
                onClick={() => {
                  setChannelAction({
                    kind: "bulk-move",
                    sourceChannelIds,
                  });
                }}
              >
                Move channel
              </Button>
            </>
          )}
          {canUpdate && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              aria-haspopup="dialog"
              onClick={() => {
                setFilterAction({ kind: "bulk" });
              }}
            >
              Set filters for a channel
            </Button>
          )}
          {canCreate && (
            <Button
              type="button"
              size="sm"
              aria-haspopup="dialog"
              onClick={() => {
                setAddOpen(true);
              }}
            >
              + Add subscription
            </Button>
          )}
        </div>
      </div>

      <SubscriptionPermissionErrorsBanner
        errors={permissionErrors}
        channels={channels}
        canUpdate={canUpdate}
        onMoveFeeds={(fromChannelId) => {
          setChannelAction({ kind: "bulk-move", fromChannelId });
        }}
      />

      {removeMutation.error && (
        <p className="text-sm text-scout-danger">
          Failed to remove: {removeMutation.error.message}
        </p>
      )}
      {error !== null && <p className="text-sm text-scout-danger">{error}</p>}
      {message !== null && (
        <p role="status" className="text-sm text-scout-subtle">
          {message}
        </p>
      )}

      <LoadingBlock
        values={{ subscriptions: subsValue }}
        renderError={(errors) => (
          <ErrorPanel
            title="Unable to load subscriptions"
            detail={Loaded.messageOf(errors[0].error)}
            onRetry={() => {
              void subsQuery.refetch();
            }}
          />
        )}
      >
        {({ subscriptions }, meta) => (
          <>
            <StaleState errors={meta.errors} />
            {meta.errors.length === 0 && subscriptions.length === 0 && (
              <NoSubscriptions />
            )}

            {subscriptions.length > 0 && (
              <SubscriptionsTable
                guildId={guildId}
                subscriptions={subscriptions}
                channels={channels}
                canCreate={canCreate}
                canUpdate={canUpdate}
                canDelete={canDelete}
                mutePending={muteMutation.isPending}
                removePending={removeMutation.isPending}
                onEditFilters={(sub) => {
                  setFilterAction({
                    kind: "edit",
                    alias: sub.player.alias,
                    channelId: sub.channelId,
                    initial: sub.filters,
                  });
                }}
                onMove={(sub) => {
                  setChannelAction({
                    kind: "move",
                    alias: sub.player.alias,
                    fromChannelId: sub.channelId,
                  });
                }}
                onToggleMute={(sub) => {
                  muteMutation.mutate({
                    guildId,
                    channelId: sub.channelId,
                    alias: sub.player.alias,
                    isMuted: !sub.isMuted,
                  });
                }}
                onAddChannel={(sub) => {
                  setChannelAction({
                    kind: "add-channel",
                    alias: sub.player.alias,
                  });
                }}
                onRemove={(sub) => {
                  removeMutation.mutate({
                    guildId,
                    channelId: sub.channelId,
                    alias: sub.player.alias,
                  });
                }}
              />
            )}

            <LoadMore
              hasNextPage={subsQuery.hasNextPage}
              isFetchingNextPage={subsQuery.isFetchingNextPage}
              onLoadMore={() => {
                void subsQuery.fetchNextPage();
              }}
            />
          </>
        )}
      </LoadingBlock>

      <AddSubscriptionDialogFromQuery
        guildId={guildId}
        channelsQuery={channelsQuery}
        open={isAddOpen}
        onOpenChange={setAddOpen}
        onAdded={() => {
          void queryClient.invalidateQueries({ queryKey: subsKey });
          invalidatePlayerSurfaces();
          setAddOpen(false);
        }}
      />
      <SubscriptionChannelDialog
        guildId={guildId}
        channels={channels}
        action={channelAction}
        onOpenChange={(open) => {
          if (!open) setChannelAction(null);
        }}
        onDone={(nextMessage) => {
          setMessage(nextMessage);
          setError(null);
          setChannelAction(null);
          void queryClient.invalidateQueries({ queryKey: subsKey });
          void queryClient.invalidateQueries({ queryKey: permissionErrorsKey });
          invalidatePlayerSurfaces();
        }}
      />
      <SubscriptionFilterDialog
        guildId={guildId}
        channels={channels}
        action={filterAction}
        onOpenChange={(open) => {
          if (!open) setFilterAction(null);
        }}
        onDone={(nextMessage) => {
          setMessage(nextMessage);
          setError(null);
          setFilterAction(null);
          void queryClient.invalidateQueries({ queryKey: subsKey });
          invalidatePlayerSurfaces();
        }}
      />
    </div>
  );
}
