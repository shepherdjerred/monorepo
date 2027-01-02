import type { DiscordChannelId, DiscordGuildId } from "@scout-for-lol/data";
import { useState } from "react";
import {
  SubscriptionChannelDialog,
  type SubscriptionChannelAction,
} from "#src/components/subscription/subscription-channel-dialog.tsx";
import {
  SubscriptionFilterDialog,
  type SubscriptionFilterAction,
} from "#src/components/subscription/subscription-filter-dialog.tsx";

/** The move and filter dialogs a page can open, and the ways to open them. */
export function useSubscriptionForms(input: {
  guildId: DiscordGuildId;
  channels: { id: DiscordChannelId; name: string }[];
  onDone: (message: string) => void;
}) {
  const [channelAction, setChannelAction] =
    useState<SubscriptionChannelAction | null>(null);
  const [filterAction, setFilterAction] =
    useState<SubscriptionFilterAction | null>(null);
  const done = (message: string) => {
    setChannelAction(null);
    setFilterAction(null);
    input.onDone(message);
  };
  return {
    openChannel: setChannelAction,
    openFilters: setFilterAction,
    dialogs: (
      <>
        <SubscriptionChannelDialog
          guildId={input.guildId}
          channels={input.channels}
          action={channelAction}
          onOpenChange={(open) => {
            if (!open) setChannelAction(null);
          }}
          onDone={done}
        />
        <SubscriptionFilterDialog
          guildId={input.guildId}
          channels={input.channels}
          action={filterAction}
          onOpenChange={(open) => {
            if (!open) setFilterAction(null);
          }}
          onDone={done}
        />
      </>
    ),
  };
}
