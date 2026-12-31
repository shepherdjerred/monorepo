import type { DiscordGuildId } from "@scout-for-lol/data";
import {
  type GuildNavigationItem,
  guildWorkspacePath,
} from "#src/lib/routes/app-navigation.ts";
import type { ServerLink } from "#src/lib/server/my-servers.ts";

/** Sections the management page has no panel for. */
const UNPANELLED: ReadonlySet<string> = new Set(["customs", "hall-of-fame"]);

/** Features outside the management routes that a server can have switched on. */
const FEATURES: ReadonlySet<string> = new Set(["Duels", "Dares"]);

/**
 * Everything on for a server, and open to this person, that the management page
 * would otherwise not lead to.
 */
export function moreLinks(input: {
  guildId: DiscordGuildId;
  /** The sections this person may open. */
  sections: readonly GuildNavigationItem[];
  /** What the server's own page can lead to for them. */
  serverLinks: readonly ServerLink[];
}): ServerLink[] {
  return [
    ...input.sections
      .filter((item) => UNPANELLED.has(item.to))
      .map((item) => ({
        to: `${guildWorkspacePath(input.guildId)}/${item.to}`,
        label: item.label,
      })),
    ...input.serverLinks.filter((link) => FEATURES.has(link.label)),
  ];
}
