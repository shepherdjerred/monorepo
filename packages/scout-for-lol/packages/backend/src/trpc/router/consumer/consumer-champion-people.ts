import type { LeaguePuuid } from "@scout-for-lol/domain/identity/league-account.ts";
import type {
  DiscordAccountId,
  DiscordGuildId,
} from "@scout-for-lol/domain/identity/discord.ts";
import { TRPCError } from "@trpc/server";
import { DiscordGuildIdSchema } from "@scout-for-lol/data";
import { prisma } from "#src/database/index.ts";
import { assertConsumerPlayerScope } from "#src/consumer/player-access.ts";
import { groupPeople, personPuuids } from "#src/lib/player-profile/people.ts";

const ScopedPlayerSelect = {
  id: true,
  alias: true,
  serverId: true,
  discordId: true,
  accounts: {
    select: {
      puuid: true,
      riotGameName: true,
      riotTagLine: true,
      region: true,
    },
  },
} as const;

async function findScopedPlayers(guildIds: readonly DiscordGuildId[]) {
  return await prisma.player.findMany({
    where: { serverId: { in: [...guildIds] } },
    select: ScopedPlayerSelect,
  });
}

export type ScopedChampionPlayer = Awaited<
  ReturnType<typeof findScopedPlayers>
>[number];

/**
 * The players in the requested guilds (default: every guild the viewer can
 * use), after the same per-request access check every consumer page makes.
 */
export async function getScopedChampionPlayers(
  user: Parameters<typeof assertConsumerPlayerScope>[0],
  requestedGuildIds: readonly DiscordGuildId[] | undefined,
) {
  const accessibleGuilds = await assertConsumerPlayerScope(user);
  const accessibleIds = new Set(accessibleGuilds.map((guild) => guild.id));
  const selectedGuildIds =
    requestedGuildIds ??
    accessibleGuilds.map((guild) => DiscordGuildIdSchema.parse(guild.id));
  if (selectedGuildIds.some((guildId) => !accessibleIds.has(guildId))) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Requested guild is outside the current player scope",
    });
  }
  return {
    accessibleGuilds,
    players: await findScopedPlayers(selectedGuildIds),
  };
}

export type ChampionPagePerson = {
  /** The lowest player id among the person's rows. */
  playerId: number;
  /** Every player row the person has in scope, in id order. */
  playerIds: number[];
  alias: string;
  isViewer: boolean;
  guilds: { guildId: DiscordGuildId; name: string }[];
  puuids: LeaguePuuid[];
  /**
   * The player row that tracks each account, lowest id first. A page that
   * links one of the person's games needs the row that owns the game's
   * account: the Match page only opens for a player that was in the match.
   */
  playerIdByPuuid: Map<string, number>;
};

/** The lowest-id row that tracks each account of a person. */
function playerIdByPuuid(
  members: readonly ScopedChampionPlayer[],
): Map<string, number> {
  const owners = new Map<string, number>();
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
  players: readonly ScopedChampionPlayer[];
  guildNames: ReadonlyMap<string, string>;
  viewerDiscordId: DiscordAccountId;
}): ChampionPagePerson[] {
  return groupPeople(options.players)
    .map((members) => {
      const primary = members[0];
      if (primary === undefined) throw new Error("A person has no player");
      const guilds = new Map<DiscordGuildId, string>();
      for (const member of members) {
        const guildName = options.guildNames.get(member.serverId);
        if (guildName === undefined) {
          throw new Error("Champion page returned an unscoped guild");
        }
        guilds.set(DiscordGuildIdSchema.parse(member.serverId), guildName);
      }
      return {
        playerId: primary.id,
        playerIds: members.map((member) => member.id),
        alias: primary.alias,
        isViewer: members.some(
          (member) => member.discordId === options.viewerDiscordId,
        ),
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
  user: Parameters<typeof assertConsumerPlayerScope>[0],
  requestedGuildIds: readonly DiscordGuildId[] | undefined,
) {
  const { accessibleGuilds, players } = await getScopedChampionPlayers(
    user,
    requestedGuildIds,
  );
  const people = groupChampionPagePeople({
    players,
    guildNames: new Map(
      accessibleGuilds.map((guild) => [guild.id, guild.name] as const),
    ),
    viewerDiscordId: user.discordId,
  });
  return { accessibleGuilds, people };
}

export function pageEntries(people: readonly ChampionPagePerson[]) {
  return people.map((person) => ({
    entryKey: person.playerId.toString(),
    puuids: person.puuids,
  }));
}
