import type { DiscordChannelId, DiscordGuildId } from "@scout-for-lol/data";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { useInvalidateSubscriptions } from "#src/hooks/servers/use-guild-subscriptions.ts";
import { analyticsMeta } from "#src/lib/analytics.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";
import { plural } from "#src/lib/server/manage.ts";
import { removeResultOutcome } from "#src/lib/subscription-result-messages.ts";

/**
 * Take every player out of a channel, one removal at a time. Whoever could not
 * be removed is named; the rest stay removed.
 */
export function useStopChannel(input: {
  guildId: DiscordGuildId;
  channelId: DiscordChannelId;
  channelLabel: string;
  onDone: (message: string) => void;
}) {
  const trpc = useTRPC();
  const invalidate = useInvalidateSubscriptions();
  const [pending, setPending] = useState(false);
  const [failures, setFailures] = useState<string[]>([]);
  const remove = useMutation(
    trpc.subscription.remove.mutationOptions({
      meta: analyticsMeta("subscription_removed"),
    }),
  );

  const removeOne = async (alias: string): Promise<string | undefined> => {
    try {
      const outcome = removeResultOutcome(
        await remove.mutateAsync({
          guildId: input.guildId,
          channelId: input.channelId,
          alias,
        }),
      );
      return outcome.ok ? undefined : `${alias}: ${outcome.message}`;
    } catch (error) {
      return `${alias}: ${error instanceof Error ? error.message : String(error)}`;
    }
  };

  const stop = async (aliases: readonly string[], othersPost: boolean) => {
    const others = othersPost
      ? " Reports and competitions in this channel keep posting."
      : "";
    const question = `Stop posting ${plural(aliases.length, "player")}’s games in ${input.channelLabel}?${others}`;
    if (!globalThis.confirm(question)) return;
    setPending(true);
    setFailures([]);
    const failed: string[] = [];
    for (const alias of aliases) {
      const failure = await removeOne(alias);
      if (failure !== undefined) failed.push(failure);
    }
    setPending(false);
    setFailures(failed);
    await invalidate();
    const removed = aliases.length - failed.length;
    if (removed > 0) {
      input.onDone(
        `Removed ${plural(removed, "player")} from ${input.channelLabel}.`,
      );
    }
  };

  return { pending, failures, stop };
}
