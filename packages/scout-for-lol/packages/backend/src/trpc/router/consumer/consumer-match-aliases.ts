import type { DiscordGuildId } from "@scout-for-lol/domain/identity/discord.ts";
import type { PersonId } from "@scout-for-lol/data";
import type { ScopedPlayer } from "#src/lib/viewer/people-in-scope.ts";
import type { LakeMatchParticipantRow } from "#src/reports/duckdb/consumer/profile-lake-reads.ts";

export type MatchAliasEntry = {
  playerId: PersonId;
  alias: string;
  /** Null for the viewer when no server of theirs tracks them. */
  guildName: string | null;
};

/**
 * What the viewer calls each participant they can see, in the order the people
 * are given, with the selected player's own server first when a participant is
 * tracked in several. A name comes only from the people in the viewer's scope.
 */
export function resolveMatchAliasesByPuuid(input: {
  readonly guilds: readonly { id: DiscordGuildId; name: string }[];
  readonly people: readonly ScopedPlayer[];
  readonly rows: readonly LakeMatchParticipantRow[];
  readonly preferredServerId: DiscordGuildId | null;
}): Map<string, MatchAliasEntry[]> {
  const { guilds, people, rows, preferredServerId } = input;
  const inMatch = new Set<string>(
    rows.flatMap((row) => (row.puuid === null ? [] : [row.puuid])),
  );
  const guildNameById = new Map(
    guilds.map((guild) => [guild.id, guild.name] as const),
  );
  const prioritized = people.toSorted(
    (left, right) =>
      Number(right.serverId === preferredServerId) -
      Number(left.serverId === preferredServerId),
  );
  const aliasesByPuuid = new Map<string, MatchAliasEntry[]>();
  for (const player of prioritized) {
    const guildName =
      player.serverId === null ? null : guildNameById.get(player.serverId);
    if (guildName === undefined) {
      throw new Error("Tracked match alias resolved outside its request scope");
    }
    for (const account of player.accounts) {
      if (!inMatch.has(account.puuid)) continue;
      const aliases = aliasesByPuuid.get(account.puuid) ?? [];
      aliases.push({ playerId: player.id, alias: player.alias, guildName });
      aliasesByPuuid.set(account.puuid, aliases);
    }
  }
  return aliasesByPuuid;
}
