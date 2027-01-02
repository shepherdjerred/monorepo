import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { DiscordGuildId } from "@scout-for-lol/data";
import { useTRPC } from "#src/lib/query/trpc.ts";
import type { SetupRead } from "#src/components/onboarding/onboarding-step-view.tsx";

function setupRead(query: {
  isError: boolean;
  isPending: boolean;
  data: unknown;
  refetch: () => Promise<unknown>;
}): SetupRead {
  const retry = async () => {
    await query.refetch();
  };
  // A failed refresh keeps showing what was already read.
  if (query.data === undefined) {
    if (query.isError) return { status: "error", retry };
    if (query.isPending) return { status: "pending", retry };
  }
  return { status: "ready", retry };
}

/** The servers, channels and players the setup steps work from. */
export function useSetupReads(guildId: DiscordGuildId | null) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const guilds = useQuery(trpc.guild.listManageable.queryOptions());
  const channels = useQuery(
    trpc.guild.listChannels.queryOptions(
      { guildId: guildId ?? "" },
      { enabled: guildId !== null },
    ),
  );
  const subs = useQuery(
    trpc.subscription.list.queryOptions(
      { guildId: guildId ?? "" },
      { enabled: guildId !== null },
    ),
  );
  return {
    guilds: guilds.data ?? [],
    guildsRead: setupRead(guilds),
    channels: channels.data ?? [],
    channelsRead: setupRead(channels),
    subs: subs.data?.items ?? [],
    subsRead: setupRead(subs),
    onRefreshGuilds: async () => {
      await queryClient.invalidateQueries({
        queryKey: trpc.guild.listManageable.pathKey(),
      });
    },
    onInvalidateSubs: async () => {
      await queryClient.invalidateQueries({
        queryKey: trpc.subscription.list.pathKey(),
      });
    },
  };
}
