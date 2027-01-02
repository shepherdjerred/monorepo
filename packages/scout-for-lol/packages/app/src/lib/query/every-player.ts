import type { DiscordGuildId } from "@scout-for-lol/data";
import type { QueryKey } from "@tanstack/react-query";
import { everyPageQuery } from "#src/lib/query/read-every-page.ts";
import type { trpcClient } from "#src/lib/query/trpc.ts";

/**
 * All of a server's players as one query, so the list can count and search
 * them. The key sits under `player.listPlayers`, so invalidating that path
 * refreshes it.
 */
export function everyPlayerOptions(input: {
  client: typeof trpcClient;
  pathKey: QueryKey;
  guildId: DiscordGuildId;
}) {
  const { client, pathKey, guildId } = input;
  return everyPageQuery([...pathKey, "every", guildId], ({ page, signal }) =>
    client.player.listPlayers.query({ guildId, ...page }, { signal }),
  );
}
