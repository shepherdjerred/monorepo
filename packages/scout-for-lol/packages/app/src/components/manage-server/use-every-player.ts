import type { DiscordGuildId } from "@scout-for-lol/data";
import { useQuery } from "@tanstack/react-query";
import { everyPlayerOptions } from "#src/lib/query/every-player.ts";
import { STALE_TIME_SLOW_LIST } from "#src/lib/query/stale-times.ts";
import { useTRPC, useTRPCClient } from "#src/lib/query/trpc.ts";

/** All of a server's players, whether or not any channel posts their games. */
export function useEveryPlayer(guildId: DiscordGuildId, enabled = true) {
  const trpc = useTRPC();
  const client = useTRPCClient();
  return useQuery({
    ...everyPlayerOptions({
      client,
      pathKey: trpc.player.listPlayers.pathKey(),
      guildId,
    }),
    enabled,
    staleTime: STALE_TIME_SLOW_LIST,
  });
}
