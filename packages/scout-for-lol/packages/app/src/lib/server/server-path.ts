import type { DiscordGuildId } from "@scout-for-lol/data";

/**
 * Where one Discord server's community page lives. Pages that show a server's
 * name (Home, Player) link here.
 *
 * Under `/servers`, not `/g`: `/g/:guildId` is the admin workspace, and
 * `/halls` and `/duels` are the other consumer pages named for what they show.
 */
export function serverPath(guildId: DiscordGuildId): string {
  return `/servers/${guildId}`;
}
