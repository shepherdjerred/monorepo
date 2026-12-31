import { type DiscordGuildId, DiscordGuildIdSchema } from "@scout-for-lol/data";
import {
  guildWorkspacePath,
  type ServerMenuEntry,
} from "#src/lib/routes/app-navigation.ts";
import type { RouterOutputs } from "#src/lib/query/trpc.ts";

type NamedGuild = { id: string; name: string };

/** What the server's own page can lead to, for this person. */
export type ServerLink = { label: string; to: string };

export type MyServer = ServerMenuEntry & { links: readonly ServerLink[] };

/**
 * Each list is the answer of an existing access check, so a server or a link
 * is here only when the page behind it would open.
 */
export type ServerSources = {
  shared: readonly NamedGuild[];
  manageable: readonly NamedGuild[];
  halls: readonly NamedGuild[];
  duels: readonly NamedGuild[];
  dares: readonly NamedGuild[];
};

/** Let in while sharing no server, which Scout checked rather than assumed. */
export function sharesNoServer(
  status: RouterOutputs["consumerPlayer"]["status"] | undefined,
): boolean {
  return (
    status?.state === "available" &&
    status.servers === "available" &&
    status.guildCount === 0
  );
}

function holds(guilds: readonly NamedGuild[], id: DiscordGuildId): boolean {
  return guilds.some((guild) => guild.id === id);
}

/**
 * Every server the person can open something in, by name. A server can be
 * manageable, or run a feature, without having a community page: it is still
 * listed, because its server page is the only way to those links.
 */
export function mergeServers(sources: ServerSources): MyServer[] {
  const names = new Map<DiscordGuildId, string>();
  for (const guild of Object.values(sources).flat()) {
    names.set(DiscordGuildIdSchema.parse(guild.id), guild.name);
  }
  return [...names]
    .map(([id, name]) => ({
      id,
      name,
      links: [
        ...(holds(sources.manageable, id)
          ? [{ label: "Manage server", to: guildWorkspacePath(id) }]
          : []),
        ...(holds(sources.halls, id)
          ? [{ label: "Hall of Fame", to: `/halls/${id}` }]
          : []),
        ...(holds(sources.duels, id)
          ? [{ label: "Duels", to: `/duels/${id}` }]
          : []),
        ...(holds(sources.dares, id)
          ? [{ label: "Dares", to: `/dares?server=${id}` }]
          : []),
      ],
    }))
    .toSorted(
      (left, right) =>
        left.name.localeCompare(right.name) || left.id.localeCompare(right.id),
    );
}

/** How many servers a long list opens with. */
export const MENU_SERVERS = 8;
/** Explore's chat list shares the menu, and has to stay on screen under it. */
export const EXPLORE_MENU_SERVERS = 3;

/**
 * The servers a long menu opens with. The one being looked at is always among
 * them. A list that would hide a single server shows it instead, since the
 * button to reveal it takes the same room.
 */
export function collapsedServers<T extends ServerMenuEntry>(
  servers: readonly T[],
  options: { limit: number; currentId: string | undefined },
): readonly T[] {
  const { limit, currentId } = options;
  if (servers.length <= limit + 1) return servers;
  return servers.filter(
    (server, index) => index < limit || server.id === currentId,
  );
}
