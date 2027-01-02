import type { DiscordGuildId } from "@scout-for-lol/data";
import type { QueryKey } from "@tanstack/react-query";
import { everyPageQuery } from "#src/lib/query/read-every-page.ts";
import type { trpcClient } from "#src/lib/query/trpc.ts";

/**
 * All of a server's subscriptions as one query. The endpoint pages them, and
 * grouping by channel needs every one. The key sits under `subscription.list`,
 * so invalidating that path refreshes it.
 */
export function everySubscriptionOptions(input: {
  client: typeof trpcClient;
  pathKey: QueryKey;
  guildId: DiscordGuildId;
}) {
  const { client, pathKey, guildId } = input;
  return everyPageQuery([...pathKey, "every", guildId], ({ page, signal }) =>
    client.subscription.list.query({ guildId, ...page }, { signal }),
  );
}
