import type { DiscordChannelId, DiscordGuildId } from "@scout-for-lol/data";
import type { SubscriptionChange } from "#src/components/manage-server/change-menu.tsx";
import type { useSubscriptionForms } from "#src/components/manage-server/use-subscription-forms.tsx";
import type { useSubscriptionActions } from "#src/hooks/servers/use-guild-subscriptions.ts";
import type { ManagedSubscription } from "#src/lib/server/manage.ts";

/** What a viewer may do to one player's posts in a channel. */
export function playerChange(input: {
  guildId: DiscordGuildId;
  channelId: DiscordChannelId;
  permissions: {
    canCreate: boolean;
    canUpdate: boolean;
    canDelete: boolean;
  };
  actions: ReturnType<typeof useSubscriptionActions>;
  forms: ReturnType<typeof useSubscriptionForms>;
}): SubscriptionChange<ManagedSubscription> {
  const { guildId, channelId, permissions, actions, forms } = input;
  return {
    mutePending: actions.mute.isPending,
    removePending: actions.remove.isPending,
    ...(permissions.canUpdate
      ? {
          onEditFilters: (sub) => {
            forms.openFilters({
              kind: "edit",
              alias: sub.player.alias,
              channelId,
              initial: sub.filters,
            });
          },
          onMove: (sub) => {
            forms.openChannel({
              kind: "move",
              alias: sub.player.alias,
              fromChannelId: channelId,
            });
          },
          onToggleMute: (sub) => {
            actions.mute.mutate({
              guildId,
              channelId,
              alias: sub.player.alias,
              isMuted: !sub.isMuted,
            });
          },
        }
      : {}),
    ...(permissions.canCreate
      ? {
          onAddChannel: (sub) => {
            forms.openChannel({
              kind: "add-channel",
              alias: sub.player.alias,
            });
          },
        }
      : {}),
    ...(permissions.canDelete
      ? {
          onRemove: (sub) => {
            actions.remove.mutate({
              guildId,
              channelId,
              alias: sub.player.alias,
            });
          },
        }
      : {}),
  };
}
