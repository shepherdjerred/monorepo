import type { DiscordChannelId, DiscordGuildId } from "@scout-for-lol/data";
import { useMutation } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useInvalidateSubscriptions } from "#src/hooks/use-guild-subscriptions.ts";
import { analyticsMeta } from "#src/lib/analytics.ts";
import {
  SubscriptionFormSchema,
  type SubscriptionFormValue,
} from "#src/lib/form-schemas.ts";
import { useAddSubscription } from "#src/lib/player/use-add-subscription.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";
import type { ChannelAddResult } from "#src/lib/server/manage.ts";

type Sent = {
  value: ReturnType<typeof SubscriptionFormSchema.parse>;
  more: readonly DiscordChannelId[];
};

/**
 * Add a player and post them in one or more channels. The first channel adds
 * the player; each further one is its own request, with the same games.
 */
export function useAddPlayer(input: {
  guildId: DiscordGuildId;
  /** Every channel took. */
  onAdded: (alias: string) => void;
}) {
  const trpc = useTRPC();
  const invalidate = useInvalidateSubscriptions();
  const sent = useRef<Sent>(null);
  const [results, setResults] = useState<ChannelAddResult[]>([]);
  const [alias, setAlias] = useState<string>();
  const [sendingMore, setSendingMore] = useState(false);
  const addChannel = useMutation(
    trpc.subscription.addChannel.mutationOptions({
      meta: analyticsMeta("subscription_channel_added"),
    }),
  );
  const setFilters = useMutation(
    trpc.subscription.setFilters.mutationOptions({
      meta: analyticsMeta("subscription_filters_set"),
    }),
  );

  const addOne = async (
    value: Sent["value"],
    channelId: DiscordChannelId,
  ): Promise<ChannelAddResult> => {
    const target = {
      guildId: input.guildId,
      alias: value.alias,
      channelId,
    };
    const base = { channelId, alias: value.alias };
    try {
      const added = await addChannel.mutateAsync(target);
      if (added.kind === "already-subscribed") {
        return { ...base, outcome: "already" };
      }
      if (added.kind !== "added") {
        return { ...base, outcome: "failed", reason: "player not found" };
      }
      if (value.filters !== null) {
        const set = await setFilters.mutateAsync({
          ...target,
          filters: value.filters,
        });
        if (set.kind !== "updated") {
          return { ...base, outcome: "failed", reason: "games not set" };
        }
      }
      return { ...base, outcome: "added" };
    } catch (error) {
      return {
        ...base,
        outcome: "failed",
        reason: error instanceof Error ? error.message : String(error),
      };
    }
  };

  const finish = async () => {
    const request = sent.current;
    if (request === null) {
      throw new Error("A player was added without a submitted form");
    }
    const { value, more } = request;
    setSendingMore(true);
    const next: ChannelAddResult[] = [
      {
        channelId: value.channelId,
        alias: value.alias,
        outcome: "added",
      },
    ];
    for (const channelId of more) {
      next.push(await addOne(value, channelId));
    }
    setSendingMore(false);
    invalidate();
    if (next.every((result) => result.outcome !== "failed")) {
      input.onAdded(value.alias);
      return;
    }
    setAlias(value.alias);
    setResults(next);
  };

  const first = useAddSubscription({
    guildId: input.guildId,
    onAdded: () => void finish(),
  });

  const submit = (
    value: SubscriptionFormValue,
    more: readonly DiscordChannelId[],
  ) => {
    sent.current = { value: SubscriptionFormSchema.parse(value), more };
    first.submit(value);
  };

  return {
    submit,
    pending: first.isPending || sendingMore,
    error: first.error,
    /** Set only when some channel did not take. */
    partial: alias === undefined ? undefined : { alias, results },
  };
}
