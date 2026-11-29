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
import { MoreHorizontal } from "lucide-react";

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
import { FilterSummary } from "#src/components/subscription/subscription-filter-summary.tsx";
import {
  muteResultOutcome,
  removeResultOutcome,
} from "#src/lib/subscription-result-messages.ts";
import { Button } from "@scout-for-lol/design-system/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@scout-for-lol/design-system/components/overlays/dropdown-menu";
import { LoadMore } from "#src/components/chrome/load-more.tsx";
import { ErrorPanel } from "#src/components/chrome/route-error-panel.tsx";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@scout-for-lol/design-system/components/table";
import { STALE_TIME_SLOW_LIST } from "#src/lib/query/stale-times.ts";

function accountLabel(account: {
  alias: string;
  region: string;
  riotGameName: string | null;
  riotTagLine: string | null;
}): string {
  const name =
    account.riotGameName === null
      ? account.alias
      : `${account.riotGameName}#${account.riotTagLine ?? ""}`;
  return `${name} (${account.region})`;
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
  const invalidatePlayerSurfaces = () => {
    // Keep the player page + Players list in sync with tab edits.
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
  const channelsQuery = useQuery(
    trpc.guild.listChannels.queryOptions(
      { guildId: safeGuildId },
      { enabled: guildId !== undefined, staleTime: STALE_TIME_SLOW_LIST },
    ),
  );
  const channels = Loaded.getOrElse(Loaded.fromQuery(channelsQuery), []);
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
      // Optimistic toggle: flip isMuted in the cached list immediately,
      // roll back on error, reconcile with the server on settle.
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
        // Application-level failures come back as a normal result (not a throw),
        // so onError's rollback never runs — undo the optimistic mute flip here
        // before the invalidation refetch reconciles.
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
      <div className="flex items-baseline justify-between">
        <h2 className="text-xl font-semibold tracking-tight">Subscriptions</h2>
        <div className="flex items-center gap-2">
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

      {removeMutation.error && (
        <p className="text-sm text-scout-danger">
          Failed to remove: {removeMutation.error.message}
        </p>
      )}
      {error !== null && <p className="text-sm text-scout-danger">{error}</p>}
      {message !== null && (
        <p className="text-sm text-scout-subtle">{message}</p>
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
              <>
                <p className="mb-2 text-xs text-scout-subtle md:hidden">
                  Swipe or scroll horizontally to see all columns.
                </p>
                <div className="rounded-md border border-border">
                  <Table className="min-w-[48rem]">
                    <caption className="sr-only">
                      Subscriptions: tracked players and the channels their
                      match reports post to
                    </caption>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Alias</TableHead>
                        <TableHead>Accounts</TableHead>
                        <TableHead>Channel</TableHead>
                        <TableHead>Filters</TableHead>
                        <TableHead className="w-1">
                          {/* Named for assistive tech rather than left empty: axe
                      flags a header cell with no accessible text
                      (empty-table-header), and a screen reader announcing
                      "blank" gives no clue what the column holds. */}
                          <span className="scout-sr-only">Actions</span>
                        </TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {subscriptions.map((sub) => {
                        const channel = channels.find(
                          (c) => c.id === sub.channelId,
                        );
                        return (
                          <TableRow key={sub.subscriptionId}>
                            <TableCell className="font-medium">
                              <Link
                                className="underline"
                                to={`/g/${guildId}/players/${encodeURIComponent(sub.player.alias)}`}
                              >
                                {sub.player.alias}
                              </Link>
                            </TableCell>
                            <TableCell className="text-scout-subtle">
                              {sub.player.accounts
                                .map((account) => accountLabel(account))
                                .join(", ")}
                            </TableCell>
                            <TableCell className="text-scout-subtle">
                              {channel === undefined
                                ? sub.channelId
                                : `#${channel.name}`}
                            </TableCell>
                            <TableCell className="text-scout-subtle">
                              <FilterSummary
                                filters={sub.filters}
                                isMuted={sub.isMuted}
                              />
                            </TableCell>
                            <TableCell>
                              <div className="flex items-center justify-end gap-1">
                                {canUpdate && (
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    aria-haspopup="dialog"
                                    onClick={() => {
                                      setFilterAction({
                                        kind: "edit",
                                        alias: sub.player.alias,
                                        channelId: sub.channelId,
                                        initial: sub.filters,
                                      });
                                    }}
                                  >
                                    Edit filters
                                  </Button>
                                )}
                                {(canUpdate || canCreate || canDelete) && (
                                  <DropdownMenu>
                                    <DropdownMenuTrigger asChild>
                                      <Button
                                        type="button"
                                        variant="ghost"
                                        size="icon"
                                        aria-label={`Actions for ${sub.player.alias}`}
                                      >
                                        <MoreHorizontal className="h-4 w-4" />
                                      </Button>
                                    </DropdownMenuTrigger>
                                    <DropdownMenuContent align="end">
                                      {canUpdate && (
                                        <>
                                          <DropdownMenuItem
                                            onSelect={() => {
                                              setChannelAction({
                                                kind: "move",
                                                alias: sub.player.alias,
                                                fromChannelId: sub.channelId,
                                              });
                                            }}
                                          >
                                            Move to another channel
                                          </DropdownMenuItem>
                                          <DropdownMenuItem
                                            disabled={muteMutation.isPending}
                                            onSelect={() => {
                                              muteMutation.mutate({
                                                guildId,
                                                channelId: sub.channelId,
                                                alias: sub.player.alias,
                                                isMuted: !sub.isMuted,
                                              });
                                            }}
                                          >
                                            {sub.isMuted ? "Unmute" : "Mute"}
                                          </DropdownMenuItem>
                                        </>
                                      )}
                                      {canCreate && (
                                        <DropdownMenuItem
                                          onSelect={() => {
                                            setChannelAction({
                                              kind: "add-channel",
                                              alias: sub.player.alias,
                                            });
                                          }}
                                        >
                                          Add channel
                                        </DropdownMenuItem>
                                      )}
                                      {canDelete && (
                                        <>
                                          <DropdownMenuSeparator />
                                          <DropdownMenuItem
                                            disabled={removeMutation.isPending}
                                            className="text-scout-danger focus:text-scout-danger"
                                            onSelect={() => {
                                              if (
                                                !globalThis.confirm(
                                                  `Remove "${sub.player.alias}" from this channel?`,
                                                )
                                              ) {
                                                return;
                                              }
                                              removeMutation.mutate({
                                                guildId,
                                                channelId: sub.channelId,
                                                alias: sub.player.alias,
                                              });
                                            }}
                                          >
                                            Remove
                                          </DropdownMenuItem>
                                        </>
                                      )}
                                    </DropdownMenuContent>
                                  </DropdownMenu>
                                )}
                              </div>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
              </>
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
