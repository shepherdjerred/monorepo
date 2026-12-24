import type { DiscordGuildId } from "@scout-for-lol/domain/identity/discord.ts";
import { prisma } from "#src/database/index.ts";
import { MULTI_GUILD_SERVER_ORDER } from "#src/database/tenancy/prisma.ts";
import type { LakeMatchParticipantRow } from "#src/reports/duckdb/consumer/profile-lake-reads.ts";

export type MatchAliasEntry = {
  playerId: number;
  alias: string;
  guildName: string;
};

/**
 * Resolve tracked match participant aliases across the viewer's guilds in
 * deterministic order, prioritizing the selected player's own server when a
 * participant is tracked in multiple shared guilds.
 */
export async function resolveMatchAliasesByPuuid(input: {
  readonly guilds: readonly { id: DiscordGuildId; name: string }[];
  readonly rows: readonly LakeMatchParticipantRow[];
  readonly preferredServerId: DiscordGuildId | undefined;
}): Promise<Map<string, MatchAliasEntry[]>> {
  const { guilds, rows, preferredServerId } = input;
  const trackedAccounts = await prisma.account.findMany({
    where: {
      puuid: {
        in: rows.flatMap((row) => (row.puuid === null ? [] : [row.puuid])),
      },
      serverId: { in: guilds.map((guild) => guild.id) },
    },
    orderBy: MULTI_GUILD_SERVER_ORDER,
    select: {
      puuid: true,
      player: { select: { id: true, alias: true, serverId: true } },
    },
  });
  const prioritized =
    preferredServerId === undefined
      ? trackedAccounts
      : trackedAccounts.toSorted((left, right) => {
          const leftRank = left.player.serverId === preferredServerId ? 0 : 1;
          const rightRank = right.player.serverId === preferredServerId ? 0 : 1;
          return leftRank - rightRank;
        });
  const guildNameById = new Map(
    guilds.map((guild) => [guild.id, guild.name] as const),
  );
  const aliasesByPuuid = new Map<string, MatchAliasEntry[]>();
  for (const account of prioritized) {
    const guildName = guildNameById.get(account.player.serverId);
    if (guildName === undefined) {
      throw new Error("Tracked match alias resolved outside its request scope");
    }
    const aliases = aliasesByPuuid.get(account.puuid) ?? [];
    aliases.push({
      playerId: account.player.id,
      alias: account.player.alias,
      guildName,
    });
    aliasesByPuuid.set(account.puuid, aliases);
  }
  return aliasesByPuuid;
}
