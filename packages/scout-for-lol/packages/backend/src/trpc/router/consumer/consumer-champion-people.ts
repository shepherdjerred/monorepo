import type { LeaguePuuid } from "@scout-for-lol/domain/identity/league-account.ts";
import type { DiscordGuildId } from "@scout-for-lol/domain/identity/discord.ts";
import { TRPCError } from "@trpc/server";
import type { PersonId } from "@scout-for-lol/data";
import { assertPlayerViewer } from "#src/consumer/viewer/player-viewer.ts";
import {
  loadPeopleInScope,
  type ScopedPlayer,
} from "#src/lib/viewer/people-in-scope.ts";
import {
  serversState,
  viewerGuilds,
  withServers,
} from "#src/lib/viewer/scope.ts";
import type { AccountUser } from "#src/lib/account-user.ts";
import { groupPeople, personPuuids } from "#src/lib/player-profile/people.ts";

/**
 * The players in the requested guilds (default: everyone the viewer can see),
 * after the same per-request access check every consumer page makes.
 */
export async function getScopedChampionPlayers(
  user: AccountUser,
  requestedGuildIds: readonly DiscordGuildId[] | undefined,
) {
  const viewer = await assertPlayerViewer(user);
  const accessibleGuilds = viewerGuilds(viewer);
  if (requestedGuildIds === undefined) {
    return {
      accessibleGuilds,
      players: await loadPeopleInScope(viewer),
      servers: serversState(viewer),
    };
  }
  if (viewer.servers.state === "unavailable") throw viewer.servers.error;
  const selected = accessibleGuilds.filter((guild) =>
    requestedGuildIds.includes(guild.id),
  );
  if (requestedGuildIds.some((id) => !selected.some((g) => g.id === id))) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Requested guild is outside the current player scope",
    });
  }
  return {
    accessibleGuilds,
    players: await loadPeopleInScope(withServers(viewer, selected)),
    servers: serversState(viewer),
  };
}

export type ChampionPagePerson = {
  /** The lowest player id among the person's rows. */
  playerId: PersonId;
  /** Every player row the person has in scope, in id order. */
  playerIds: PersonId[];
  alias: string;
  isViewer: boolean;
  guilds: { guildId: DiscordGuildId; name: string }[];
  puuids: LeaguePuuid[];
  /**
   * The player row that tracks each account, lowest id first. A page that
   * links one of the person's games needs the row that owns the game's
   * account: the Match page only opens for a player that was in the match.
   */
  playerIdByPuuid: Map<string, PersonId>;
};

/** The lowest-id row that tracks each account of a person. */
function playerIdByPuuid(
  members: readonly ScopedPlayer[],
): Map<string, PersonId> {
  const owners = new Map<string, PersonId>();
  for (const member of members) {
    for (const account of member.accounts) {
      if (!owners.has(account.puuid)) owners.set(account.puuid, member.id);
    }
  }
  return owners;
}

/**
 * One entry per real person, as the roster groups them (`groupPeople`: a
 * shared Discord link or a shared PUUID). A person with several accounts has
 * one entry, and a person in several of the viewer's servers is one entry
 * too, even when only one of their rows has a Discord link, so a champion's
 * games and players are counted once however many accounts or servers they
 * are in.
 */
export function groupChampionPagePeople(options: {
  players: readonly ScopedPlayer[];
  guildNames: ReadonlyMap<string, string>;
}): ChampionPagePerson[] {
  return groupPeople(options.players)
    .map((members) => {
      const primary = members[0];
      if (primary === undefined) throw new Error("A person has no player");
      const guilds = new Map<DiscordGuildId, string>();
      for (const member of members) {
        if (member.serverId === null) continue;
        const guildName = options.guildNames.get(member.serverId);
        if (guildName === undefined) {
          throw new Error("Champion page returned an unscoped guild");
        }
        guilds.set(member.serverId, guildName);
      }
      return {
        playerId: primary.id,
        playerIds: members.map((member) => member.id),
        alias: primary.alias,
        isViewer: members.some((member) => member.isViewer),
        guilds: [...guilds]
          .map(([guildId, name]) => ({ guildId, name }))
          .toSorted((left, right) => left.name.localeCompare(right.name)),
        puuids: personPuuids(members),
        // Members are in id order, so the first row to track an account owns it.
        playerIdByPuuid: playerIdByPuuid(members),
      };
    })
    .filter((person) => person.puuids.length > 0);
}

/** The people a champion page covers, after the per-request access check. */
export async function getChampionPagePeople(
  user: AccountUser,
  requestedGuildIds: readonly DiscordGuildId[] | undefined,
) {
  const { accessibleGuilds, players, servers } = await getScopedChampionPlayers(
    user,
    requestedGuildIds,
  );
  const people = groupChampionPagePeople({
    players,
    guildNames: new Map(
      accessibleGuilds.map((guild) => [guild.id, guild.name] as const),
    ),
  });
  return { accessibleGuilds, people, servers };
}

export function pageEntries(people: readonly ChampionPagePerson[]) {
  return people.map((person) => ({
    entryKey: person.playerId.toString(),
    puuids: person.puuids,
  }));
}
