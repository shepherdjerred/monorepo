import { useQuery } from "@tanstack/react-query";
import { ChannelView } from "#src/components/manage-server/channel-view.tsx";
import { STALE_TIME_SLOW_LIST } from "#src/lib/query/stale-times.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";
import { useGuildChannelParams } from "#src/lib/routes/route-params.ts";

/** `/g/:guildId/channels/:channelId`. */
export function GuildChannel() {
  const { guildId, channelId } = useGuildChannelParams();
  const trpc = useTRPC();
  const guilds = useQuery(
    trpc.guild.listManageable.queryOptions(undefined, {
      staleTime: STALE_TIME_SLOW_LIST,
    }),
  );
  return (
    <ChannelView
      key={channelId}
      guildId={guildId}
      channelId={channelId}
      serverName={
        guilds.data?.find((guild) => guild.id === guildId)?.name ?? "Server"
      }
    />
  );
}
