import { createPermissionSet, type DiscordGuildId } from "@scout-for-lol/data";
import { useQuery } from "@tanstack/react-query";
import { useTRPC } from "#src/lib/query/trpc.ts";

export type CreatableServer = { id: DiscordGuildId; name: string };

/**
 * The servers the caller may create a competition or a report in. Empty until
 * the answer is in, and after a failed read, so "New" only appears on a
 * confirmed permission.
 */
export function useCreatableServers(
  resource: "competitions" | "reports",
): CreatableServer[] {
  const trpc = useTRPC();
  const query = useQuery(trpc.guild.listManageable.queryOptions());
  if (query.isError || query.data === undefined) return [];
  return query.data
    .filter((guild) =>
      createPermissionSet(guild.permissions).can(resource, "create"),
    )
    .map((guild) => ({ id: guild.id, name: guild.name }));
}
