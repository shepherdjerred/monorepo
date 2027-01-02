import type { DiscordGuildId } from "@scout-for-lol/data";
import type { QueryKey } from "@tanstack/react-query";
import type { RouterOutputs, trpcClient } from "#src/lib/query/trpc.ts";

type Page = RouterOutputs["subscription"]["list"];
type Cursor = NonNullable<Page["nextCursor"]> | undefined;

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
  async function readFrom(
    cursor: Cursor,
    signal: AbortSignal,
  ): Promise<Page["items"]> {
    const page: Page = await client.subscription.list.query(
      {
        guildId,
        limit: 100,
        ...(cursor === undefined ? {} : { cursor }),
      },
      { signal },
    );
    const next = page.nextCursor ?? undefined;
    return next === undefined
      ? page.items
      : [...page.items, ...(await readFrom(next, signal))];
  }
  return {
    queryKey: [...pathKey, "every", guildId],
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      readFrom(undefined, signal),
  };
}
