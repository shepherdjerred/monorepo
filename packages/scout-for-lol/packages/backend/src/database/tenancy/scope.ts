import type {
  DiscordAccountId,
  DiscordGuildId,
  LeaguePuuid,
  PlayerConfigEntry,
  Region,
  ScoutUserId,
} from "@scout-for-lol/data";

const GUILD_ROSTER_BRAND: unique symbol = Symbol("GuildTrackedRoster");
const AUTHORIZED_GUILDS_BRAND: unique symbol = Symbol("AuthorizedGuildScope");

/**
 * A tracked-player roster proven at compile time to belong to ONE Discord guild.
 *
 * Because `Account` is unique on `(serverId, puuid)`, every PUUID in `players`
 * appears at most once and every alias belongs exclusively to `guildId`.
 * Production code must obtain this through `database/player-accounts.ts` rather
 * than constructing it from raw `PlayerConfigEntry[]`.
 */
export type GuildTrackedRoster = {
  readonly [GUILD_ROSTER_BRAND]: true;
  readonly guildId: DiscordGuildId;
  readonly players: readonly PlayerConfigEntry[];
};

/** A Riot account the person proved is theirs. */
export type OwnedRiotAccount = {
  readonly puuid: LeaguePuuid;
  readonly gameName: string;
  readonly tagLine: string;
};

/**
 * A verified set of Discord guilds that a signed-in user is currently authorized
 * to access. Returned by auth / feature-flag guards so multi-guild readers
 * cannot omit `serverId: { in: scope.guildIds }`.
 */
export type AuthorizedGuildScope = {
  readonly [AUTHORIZED_GUILDS_BRAND]: true;
  /** The account: owns the person's drafts, runs and conversations. */
  readonly userId: ScoutUserId;
  /**
   * Who the person is in those guilds. Null for someone with no Discord, so
   * match rows through `playersLinkedTo`, never by equality.
   */
  readonly discordId: DiscordAccountId | null;
  readonly guildIds: readonly DiscordGuildId[];
  /** Riot accounts of someone who shares no guild. Empty for everyone else. */
  readonly ownAccounts: readonly OwnedRiotAccount[];
};

/**
 * Global Riot polling account — deduplicated to one entry per PUUID, carrying
 * `serverIds` for per-guild checks (e.g. Dare voiding) and intentionally NO
 * guild-private alias or playerId.
 */
export type PollableRiotAccount = {
  readonly puuid: LeaguePuuid;
  readonly region: Region;
  readonly serverIds: readonly DiscordGuildId[];
  readonly lastMatchTime: Date | undefined;
  /** When its finished games were last checked. */
  readonly lastCheckedAt: Date | undefined;
  /** When it was last checked for a live game. */
  readonly lastLiveCheckedAt: Date | undefined;
};

/** Construct a branded guild roster (restricted to `database/` and tests). */
export function createGuildTrackedRoster(
  guildId: DiscordGuildId,
  players: readonly PlayerConfigEntry[],
): GuildTrackedRoster {
  return {
    [GUILD_ROSTER_BRAND]: true,
    guildId,
    players,
  };
}

/** Narrow a branded guild roster while preserving its compile-time guild proof. */
export function filterGuildTrackedRoster(
  roster: GuildTrackedRoster,
  predicate: (player: PlayerConfigEntry) => boolean,
): GuildTrackedRoster {
  return {
    [GUILD_ROSTER_BRAND]: true,
    guildId: roster.guildId,
    players: roster.players.filter(predicate),
  };
}

/** Construct a branded authorized guild scope (restricted to auth guards and tests). */
export function createAuthorizedGuildScope(
  user: {
    readonly id: ScoutUserId;
    readonly discordId: DiscordAccountId | null;
  },
  guildIds: readonly DiscordGuildId[],
  ownAccounts: readonly OwnedRiotAccount[] = [],
): AuthorizedGuildScope {
  return {
    [AUTHORIZED_GUILDS_BRAND]: true,
    userId: user.id,
    discordId: user.discordId,
    ownAccounts,
    guildIds: [...new Set(guildIds)].toSorted((left, right) =>
      left.localeCompare(right),
    ),
  };
}
