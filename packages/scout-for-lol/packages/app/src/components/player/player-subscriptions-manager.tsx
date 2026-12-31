import type { DiscordGuildId, DiscordChannelId } from "@scout-for-lol/data";
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTRPC } from "#src/lib/query/trpc.ts";
import type { usePermissions } from "#src/hooks/use-permissions.ts";
import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import { RowIcon } from "@scout-for-lol/design-system/domain/rows/row-icon";
import { RowList } from "@scout-for-lol/design-system/domain/rows/row-list";
import { SentenceRow } from "@scout-for-lol/design-system/domain/rows/sentence-row";
import { Hash } from "lucide-react";
import {
  ChangeMenu,
  type SubscriptionChange,
} from "#src/components/manage-server/change-menu.tsx";
import {
  ManageSection,
  NothingYet,
} from "#src/components/manage-server/manage-section.tsx";
import type { PlayerPosting } from "#src/components/player/manage/player-types.ts";
import { channelName, gamesLabel } from "#src/lib/server/manage.ts";
import {
  SubscriptionChannelDialog,
  type SubscriptionChannelAction,
} from "#src/components/subscription/subscription-channel-dialog.tsx";
import {
  SubscriptionFilterDialog,
  type SubscriptionFilterAction,
} from "#src/components/subscription/subscription-filter-dialog.tsx";
import {
  muteResultOutcome,
  removeResultOutcome,
} from "#src/lib/subscription-result-messages.ts";

type PlayerPermissions = ReturnType<typeof usePermissions>["perms"];

/**
 * Where a player's games post: the channel and filter forms, remove, and an
 * optimistic mute toggle against the player payload.
 */
export function PlayerSubscriptionsManager(props: {
  guildId: DiscordGuildId;
  alias: string;
  subscriptions: PlayerPosting[];
  channels: { id: DiscordChannelId; name: string }[] | undefined;
  perms: PlayerPermissions;
  refresh: () => void;
  setActionError: (message: string | null) => void;
}) {
  const { guildId, alias, refresh, setActionError } = props;
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const playerKey = trpc.player.getPlayer.queryKey({ guildId, alias });
  const [channelAction, setChannelAction] =
    useState<SubscriptionChannelAction | null>(null);
  const [filterAction, setFilterAction] =
    useState<SubscriptionFilterAction | null>(null);

  const removeSubscriptionMutation = useMutation(
    trpc.subscription.remove.mutationOptions({
      onSuccess: (result) => {
        const outcome = removeResultOutcome(result);
        setActionError(outcome.ok ? null : outcome.message);
        if (outcome.ok) refresh();
      },
      onError: (err) => {
        setActionError(err.message);
      },
    }),
  );
  const muteSubscriptionMutation = useMutation(
    trpc.subscription.setMuted.mutationOptions({
      // Optimistic toggle against the player payload; reconciled on settle.
      onMutate: async (variables) => {
        await queryClient.cancelQueries({ queryKey: playerKey });
        const previous = queryClient.getQueryData(playerKey);
        queryClient.setQueryData(playerKey, (data) =>
          data === undefined
            ? data
            : {
                ...data,
                subscriptions: data.subscriptions.map((subscription) =>
                  subscription.channelId === variables.channelId
                    ? { ...subscription, isMuted: variables.isMuted }
                    : subscription,
                ),
              },
        );
        return { previous };
      },
      onSuccess: (result, variables, context) => {
        // Application-level failures (not-subscribed-in-channel, player-not-found)
        // come back as a normal result, not a throw, so onError's rollback never
        // runs — undo the optimistic mute flip here before the onSettled refetch
        // reconciles (and so it isn't left stale if that refetch fails).
        if (result.kind !== "updated" && context.previous !== undefined) {
          queryClient.setQueryData(playerKey, context.previous);
        }
        const outcome = muteResultOutcome(result, variables.isMuted);
        setActionError(outcome.ok ? null : outcome.message);
      },
      onError: (err, _variables, context) => {
        if (context?.previous !== undefined) {
          queryClient.setQueryData(playerKey, context.previous);
        }
        setActionError(err.message);
      },
      onSettled: () => {
        refresh();
      },
    }),
  );

  const canUpdate = props.perms.can("subscriptions", "update");
  const canCreate = props.perms.can("subscriptions", "create");
  const labelOf = (channelId: DiscordChannelId) =>
    channelName(props.channels ?? [], channelId);
  const change: SubscriptionChange<PlayerPosting> = {
    ...(canUpdate
      ? {
          onEditFilters: (subscription) => {
            setFilterAction({
              kind: "edit",
              alias,
              channelId: subscription.channelId,
              initial: subscription.filters ?? null,
            });
          },
          onMove: (subscription) => {
            setChannelAction({
              kind: "move",
              alias,
              fromChannelId: subscription.channelId,
            });
          },
          onToggleMute: (subscription) => {
            muteSubscriptionMutation.mutate({
              guildId,
              channelId: subscription.channelId,
              alias,
              isMuted: !subscription.isMuted,
            });
          },
        }
      : {}),
    ...(props.perms.can("subscriptions", "delete")
      ? {
          onRemove: (subscription) => {
            removeSubscriptionMutation.mutate({
              guildId,
              channelId: subscription.channelId,
              alias,
            });
          },
        }
      : {}),
    mutePending: muteSubscriptionMutation.isPending,
    removePending: removeSubscriptionMutation.isPending,
  };

  return (
    <>
      <ManageSection
        title="Posts to"
        action={
          canCreate ? (
            <button
              type="button"
              aria-haspopup="dialog"
              className={chipVariants({ variant: "ghost" })}
              onClick={() => {
                setChannelAction({ kind: "add-channel", alias });
              }}
            >
              Add a channel
            </button>
          ) : undefined
        }
      >
        {props.subscriptions.length === 0 ? (
          <NothingYet>Not posting anywhere.</NothingYet>
        ) : (
          <RowList aria-label="Posts to">
            {props.subscriptions.map((subscription) => (
              <SentenceRow
                key={subscription.id}
                className="max-sm:gap-3 max-sm:px-0"
                leading={
                  <RowIcon>
                    <Hash size={20} />
                  </RowIcon>
                }
                sentence={
                  <b className="[overflow-wrap:anywhere]">
                    {labelOf(subscription.channelId)}
                  </b>
                }
                detail={
                  subscription.isMuted
                    ? "Muted"
                    : gamesLabel(subscription.filters ?? null)
                }
                trailing={
                  <ChangeMenu
                    subject={labelOf(subscription.channelId)}
                    confirmRemove={`Remove "${alias}" from ${labelOf(subscription.channelId)}?`}
                    subscription={subscription}
                    change={change}
                  />
                }
              />
            ))}
          </RowList>
        )}
      </ManageSection>

      <SubscriptionChannelDialog
        guildId={guildId}
        channels={props.channels ?? []}
        action={channelAction}
        onOpenChange={(open) => {
          if (!open) setChannelAction(null);
        }}
        onDone={() => {
          setChannelAction(null);
          refresh();
        }}
      />
      <SubscriptionFilterDialog
        guildId={guildId}
        channels={props.channels ?? []}
        action={filterAction}
        onOpenChange={(open) => {
          if (!open) setFilterAction(null);
        }}
        onDone={() => {
          setFilterAction(null);
          refresh();
        }}
      />
    </>
  );
}
