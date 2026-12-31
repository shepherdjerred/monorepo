import { DiscordGuildIdSchema } from "@scout-for-lol/data";
import { everyPlayerOptions } from "#src/lib/query/every-player.ts";
import { everySubscriptionOptions } from "#src/lib/query/every-subscription.ts";
import { queryClient } from "#src/lib/query/query-client.ts";
import { trpcOptions } from "#src/lib/query/trpc-options.ts";
import { trpcClient } from "#src/lib/query/trpc.ts";

/** Fills the cache a server's pages read, before they mount. */
export function fetchEverySubscription(guildId: string): Promise<unknown> {
  return queryClient.query(
    everySubscriptionOptions({
      client: trpcClient,
      pathKey: trpcOptions.subscription.list.pathKey(),
      guildId: DiscordGuildIdSchema.parse(guildId),
    }),
  );
}

export function fetchEveryPlayer(guildId: string): Promise<unknown> {
  return queryClient.query(
    everyPlayerOptions({
      client: trpcClient,
      pathKey: trpcOptions.player.listPlayers.pathKey(),
      guildId: DiscordGuildIdSchema.parse(guildId),
    }),
  );
}
