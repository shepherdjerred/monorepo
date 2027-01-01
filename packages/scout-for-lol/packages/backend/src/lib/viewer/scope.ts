import type { TRPCError } from "@trpc/server";
import type {
  DiscordAccountId,
  DiscordGuildId,
  ScoutUserId,
} from "@scout-for-lol/data";
import { prisma, type ExtendedPrismaClient } from "#src/database/index.ts";
import type { OwnedRiotAccount } from "#src/database/tenancy/scope.ts";
import type { PartialGuild } from "#src/lib/discord-rest.ts";
import { accessRefused } from "#src/trpc/access-refusal.ts";

/**
 * What the person may see through servers. `unavailable` is Scout not being
 * able to find out, and carries the error to answer with; it is never an empty
 * list, so a page can say its server parts are missing.
 */
export type ViewerServers =
  | { readonly state: "known"; readonly guilds: readonly PartialGuild[] }
  | { readonly state: "unavailable"; readonly error: TRPCError };

/**
 * Who is asking, and everything they may see. Built from the session on every
 * request and never kept: a server someone left, or a Riot account they
 * unlinked, is gone from their next request.
 *
 * - `server`: shares at least one server. Sees what those servers show.
 * - `solo`: shares none. Sees only their own Riot accounts.
 * - `unverified`: Discord could not say. Sees their own Riot accounts, and is
 *   told their servers are unavailable.
 */
export type ViewerScope = {
  readonly accountId: ScoutUserId;
  /** Null for someone with no Discord. Compare rows with `isViewer`. */
  readonly discordId: DiscordAccountId | null;
  readonly discordUsername: string;
  readonly ownAccounts: readonly OwnedRiotAccount[];
  /** Other people who agreed to be seen. Nobody can until friends exist. */
  readonly friends: readonly never[];
  readonly servers: ViewerServers;
  readonly audience: "server" | "solo" | "unverified";
};

/**
 * The Riot accounts someone proved are theirs, oldest link first. Reads the
 * proof alone, never a server's own list of who plays on what.
 */
export async function readOwnedRiotAccounts(
  accountId: ScoutUserId,
  database: Pick<ExtendedPrismaClient, "riotAccountPreference"> = prisma,
): Promise<OwnedRiotAccount[]> {
  return await database.riotAccountPreference.findMany({
    where: { ownerId: accountId },
    select: { puuid: true, gameName: true, tagLine: true },
    orderBy: [{ createdAt: "asc" }, { puuid: "asc" }],
  });
}

/** The same person, seeing only some of their servers. */
export function withServers(
  viewer: ViewerScope,
  guilds: readonly PartialGuild[],
): ViewerScope {
  return { ...viewer, servers: { state: "known", guilds } };
}

/** The servers to read from: none when they are unknown or there are none. */
export function viewerGuilds(viewer: ViewerScope): readonly PartialGuild[] {
  return viewer.servers.state === "known" ? viewer.servers.guilds : [];
}

export function viewerGuildIds(viewer: ViewerScope): DiscordGuildId[] {
  return viewerGuilds(viewer).map((guild) => guild.id);
}

/**
 * The servers, for something only a server has. Refuses someone who shares
 * none, and says "try again" when Scout could not find out.
 */
export function requireViewerGuilds(
  viewer: ViewerScope,
): readonly PartialGuild[] {
  if (viewer.servers.state === "unavailable") throw viewer.servers.error;
  if (viewer.servers.guilds.length === 0) {
    throw accessRefused(
      "no_shared_server",
      "This needs a server that uses Scout.",
    );
  }
  return viewer.servers.guilds;
}

/** What a page tells the app about the parts that come from servers. */
export function serversState(viewer: ViewerScope): "available" | "unavailable" {
  return viewer.servers.state === "known" ? "available" : "unavailable";
}
