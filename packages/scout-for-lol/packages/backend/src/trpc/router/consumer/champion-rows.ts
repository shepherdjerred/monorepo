import type { RiotMatchId } from "@scout-for-lol/domain/identity/brands.ts";
import {
  comparePersonIds,
  type ChampionComparisonSort,
  type DiscordGuildId,
  type PersonId,
} from "@scout-for-lol/data";
import type { ScopedPlayer } from "#src/lib/viewer/people-in-scope.ts";
import type { PartialGuild } from "#src/lib/discord-rest.ts";

export type RowGuild = { guildId: DiscordGuildId; name: string };

export function rowGuild(
  player: ScopedPlayer,
  guildById: ReadonlyMap<string, PartialGuild>,
): RowGuild | null {
  if (player.serverId === null) return null;
  const guild = guildById.get(player.serverId);
  if (guild === undefined) {
    throw new Error("Champion page returned an unscoped guild");
  }
  return { guildId: guild.id, name: guild.name };
}

/** Rows that tie on everything else: by server name, then by player. */
export function byGuildThenPlayer(
  left: { guild: RowGuild | null; playerId: PersonId },
  right: { guild: RowGuild | null; playerId: PersonId },
): number {
  return (
    (left.guild?.name ?? "").localeCompare(right.guild?.name ?? "") ||
    comparePersonIds(left.playerId, right.playerId)
  );
}

export type ComparisonRow = {
  playerId: PersonId;
  alias: string;
  /** Null for the viewer when no server of theirs tracks them. */
  guild: RowGuild | null;
  viewerLinked: boolean;
  games: number;
  wins: number;
  losses: number;
  winRate: number;
  /**
   * Ahead at 15 minutes over the same games, or `null` while the published
   * lake holds no `lane_results` rows. Only games with a 15:00 checkpoint count.
   */
  ahead15: { games: number; ahead: number } | null;
  /** The newest games on the champion, newest first, at most 10. */
  last10: { matchId: RiotMatchId; win: boolean; playedAtMs: number }[];
  kda: number;
  csPerMinute: number;
  damagePerMinute: number;
  goldPerMinute: number;
  visionPerMinute: number;
};

function metric(row: ComparisonRow, sort: ChampionComparisonSort): number {
  switch (sort) {
    case "win_rate":
      return row.winRate;
    case "games":
      return row.games;
    case "kda":
      return row.kda;
    case "cs_per_minute":
      return row.csPerMinute;
    case "damage_per_minute":
      return row.damagePerMinute;
    case "gold_per_minute":
      return row.goldPerMinute;
    case "vision_per_minute":
      return row.visionPerMinute;
    case "alias":
      return 0;
  }
}

export function comparisonOrder(
  sort: ChampionComparisonSort,
): (left: ComparisonRow, right: ComparisonRow) => number {
  return (left, right) => {
    if (sort === "alias") {
      const alias = left.alias.localeCompare(right.alias);
      if (alias !== 0) return alias;
    } else {
      const selected = metric(right, sort) - metric(left, sort);
      if (selected !== 0) return selected;
    }
    if (sort !== "games" && right.games !== left.games) {
      return right.games - left.games;
    }
    if (sort !== "kda" && right.kda !== left.kda) {
      return right.kda - left.kda;
    }
    if (sort !== "alias") {
      const alias = left.alias.localeCompare(right.alias);
      if (alias !== 0) return alias;
    }
    return byGuildThenPlayer(left, right);
  };
}
