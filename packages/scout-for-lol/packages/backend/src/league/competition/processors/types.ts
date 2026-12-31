import type {
  AccountId,
  DiscordAccountId,
  LeaguePuuid,
  ParticipantStatus,
  PlayerId,
  Rank,
  RankedQueueType,
  Ranks,
  Region,
} from "@scout-for-lol/data";

/**
 * Player with their accounts from Prisma
 * This is what we get from fetching participants with their accounts
 */
export type PlayerWithAccounts = {
  id: PlayerId;
  alias: string;
  discordId: DiscordAccountId | null;
  participantStatus?: ParticipantStatus;
  leftAt?: Date | null;
  accounts: {
    id: AccountId;
    alias: string;
    puuid: LeaguePuuid;
    region: Region;
  }[];
};

/**
 * Leaderboard entry returned by processors
 */
export type LeaderboardEntry = {
  playerId: PlayerId;
  playerName: string;
  score: number | Rank;
  metadata?: Record<string, unknown>;
  /** Discord ID of the player, if linked. Used for highlighting user position in embeds. */
  discordId?: DiscordAccountId | null;
};

/** When a rank last stood, and the day of a reset that was not for everyone. */
export type HeldRank = { at: Date; resetDay?: string };

/** A player's ranks and when they were read. */
export type RanksAt = {
  ranks: Ranks;
  at: Date;
  /** The account they are from; snapshots from before 2027 may not say. */
  puuid?: LeaguePuuid;
  /** The ladders whose rank is from before `at`: stopped by a rank reset, or
   * taken from Scout's records because Riot gave none at the end. */
  held?: Partial<Record<RankedQueueType, HeldRank>>;
};
