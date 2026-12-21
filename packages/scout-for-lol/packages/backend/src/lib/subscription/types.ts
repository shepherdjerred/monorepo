import type { LeaguePuuid } from "@scout-for-lol/domain/identity/league-account.ts";
import type {
  DiscordChannelId,
  DiscordAccountId,
} from "@scout-for-lol/domain/identity/discord.ts";
import { z } from "zod";
import {
  DiscordAccountIdSchema,
  DiscordChannelIdSchema,
  DiscordGuildIdSchema,
  QueueTypeSchema,
  RegionSchema,
  RiotIdSchema,
  SubscriptionFilterSpecSchema,
  type SubscriptionFilterSpec,
} from "@scout-for-lol/data/index.ts";
import type { ResolvedDiscordUser } from "#src/lib/discord/resolve-users.ts";

export const AddSubscriptionInputSchema = z.object({
  guildId: DiscordGuildIdSchema,
  channelId: DiscordChannelIdSchema,
  region: RegionSchema,
  riotId: RiotIdSchema,
  alias: z.string().min(1),
  discordUserId: DiscordAccountIdSchema.optional(),
  creatorDiscordId: DiscordAccountIdSchema,
  // Optional notification filters set at creation. null/absent = notify all.
  filters: SubscriptionFilterSpecSchema.nullable().optional(),
});
export type AddSubscriptionInput = z.infer<typeof AddSubscriptionInputSchema>;

export const SetSubscriptionFiltersInputSchema = z.object({
  guildId: DiscordGuildIdSchema,
  channelId: DiscordChannelIdSchema,
  alias: z.string().min(1),
  // null clears the filter (notify all).
  filters: SubscriptionFilterSpecSchema.nullable(),
  actorDiscordId: DiscordAccountIdSchema,
});
export type SetSubscriptionFiltersInput = z.infer<
  typeof SetSubscriptionFiltersInputSchema
>;

export const SetChannelFiltersInputSchema = z.object({
  guildId: DiscordGuildIdSchema,
  // When omitted, applies the filter to every subscription in the guild.
  channelId: DiscordChannelIdSchema.optional(),
  // null clears filters for every matching subscription.
  filters: SubscriptionFilterSpecSchema.nullable(),
  actorDiscordId: DiscordAccountIdSchema,
});
export type SetChannelFiltersInput = z.infer<
  typeof SetChannelFiltersInputSchema
>;

export const ExcludeQueuesInputSchema = z.object({
  guildId: DiscordGuildIdSchema,
  channelId: DiscordChannelIdSchema.optional(),
  excludedQueues: z.array(QueueTypeSchema).min(1),
  actorDiscordId: DiscordAccountIdSchema,
});
export type ExcludeQueuesInput = z.infer<typeof ExcludeQueuesInputSchema>;

export const SetSubscriptionMutedInputSchema = z.object({
  guildId: DiscordGuildIdSchema,
  channelId: DiscordChannelIdSchema,
  alias: z.string().min(1),
  isMuted: z.boolean(),
  actorDiscordId: DiscordAccountIdSchema,
});
export type SetSubscriptionMutedInput = z.infer<
  typeof SetSubscriptionMutedInputSchema
>;

export const RemoveSubscriptionInputSchema = z.object({
  guildId: DiscordGuildIdSchema,
  channelId: DiscordChannelIdSchema,
  alias: z.string().min(1),
  actorDiscordId: DiscordAccountIdSchema,
});
export type RemoveSubscriptionInput = z.infer<
  typeof RemoveSubscriptionInputSchema
>;

export const MoveSubscriptionInputSchema = z.object({
  guildId: DiscordGuildIdSchema,
  alias: z.string().min(1),
  fromChannelId: DiscordChannelIdSchema,
  toChannelId: DiscordChannelIdSchema,
  actorDiscordId: DiscordAccountIdSchema,
});
export type MoveSubscriptionInput = z.infer<typeof MoveSubscriptionInputSchema>;

export const AddSubscriptionChannelInputSchema = z.object({
  guildId: DiscordGuildIdSchema,
  alias: z.string().min(1),
  channelId: DiscordChannelIdSchema,
  actorDiscordId: DiscordAccountIdSchema,
});
export type AddSubscriptionChannelInput = z.infer<
  typeof AddSubscriptionChannelInputSchema
>;

export const ListSubscriptionsInputSchema = z.object({
  guildId: DiscordGuildIdSchema,
  limit: z.number().int().min(1).max(100).default(50),
  cursor: z.number().int().min(1).optional(),
});
export type ListSubscriptionsInput = z.infer<
  typeof ListSubscriptionsInputSchema
>;

export type LimitWarning =
  | { kind: "subscription-limit-near"; remaining: number; max: number }
  | { kind: "account-limit-near"; remaining: number; max: number };

export type AddSubscriptionResult =
  | {
      kind: "created";
      subscription: { id: number };
      account: {
        id: number;
        puuid: LeaguePuuid;
        region: string;
        alias: string;
      };
      player: {
        id: number;
        alias: string;
        accounts: { alias: string; region: string }[];
      };
      isAddingToExistingPlayer: boolean;
      isFirstSubscription: boolean;
      warnings: LimitWarning[];
    }
  | {
      kind: "account-already-subscribed";
      existingPlayerAlias: string;
      channelIds: string[];
    }
  | {
      kind: "subscription-already-exists";
      playerAlias: string;
      addedToExistingPlayer: boolean;
      // The account row is created before the duplicate-subscription check, so
      // this outcome still commits a new account. Callers need both ids to
      // audit that mutation.
      playerId: number;
      accountId: number;
      accounts: { alias: string; region: string }[];
    }
  | { kind: "subscription-limit-reached"; current: number; max: number }
  | { kind: "account-limit-reached"; current: number; max: number }
  | { kind: "riot-id-not-found"; message: string }
  | { kind: "internal-error"; message: string };

export type RemoveSubscriptionResult =
  | {
      kind: "removed";
      remainingChannelIds: string[];
      accountsKept: { alias: string; region: string }[];
    }
  | {
      kind: "not-subscribed-in-channel";
      otherChannelIds: string[];
    }
  | { kind: "player-not-found" }
  | { kind: "internal-error"; message: string };

export type MoveSubscriptionResult =
  | { kind: "moved" }
  | { kind: "player-not-found" }
  | { kind: "not-subscribed-in-from-channel" }
  | { kind: "already-subscribed-in-to-channel" }
  | { kind: "same-channel" }
  | { kind: "internal-error"; message: string };

export type AddSubscriptionChannelResult =
  | { kind: "added"; allChannelIds: string[] }
  | { kind: "player-not-found" }
  | { kind: "already-subscribed"; channelId: DiscordChannelId }
  | { kind: "internal-error"; message: string };

export type SetSubscriptionFiltersResult =
  | { kind: "updated" }
  | { kind: "player-not-found" }
  | { kind: "not-subscribed-in-channel" }
  | { kind: "internal-error"; message: string };

export type SetChannelFiltersResult =
  | { kind: "updated"; count: number }
  | { kind: "internal-error"; message: string };

export type ExcludeQueuesResult =
  | {
      kind: "updated";
      updatedCount: number;
      unchangedCount: number;
      skippedCount: number;
    }
  | { kind: "internal-error"; message: string };

export type SetSubscriptionMutedResult =
  | { kind: "updated" }
  | { kind: "player-not-found" }
  | { kind: "not-subscribed-in-channel" }
  | { kind: "internal-error"; message: string };

export type SubscriptionListItem = {
  subscriptionId: number;
  channelId: DiscordChannelId;
  player: {
    id: number;
    alias: string;
    discordId: DiscordAccountId | null;
    discordUser: ResolvedDiscordUser | null;
    accounts: {
      id: number;
      alias: string;
      region: string;
      puuid: LeaguePuuid;
      riotGameName: string | null;
      riotTagLine: string | null;
    }[];
  };
  creatorDiscordId: string;
  creatorDiscordUser: ResolvedDiscordUser | null;
  createdTime: Date;
  filters: SubscriptionFilterSpec | null;
  isMuted: boolean;
};
