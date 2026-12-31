/**
 * The bot-postable text channels of a guild, read over the bot REST API.
 *
 * Extracted from `guild.router.ts` because more than one surface has to offer
 * the same channel list — the dashboard picker and, separately, the Explore
 * agent when it prepares a create intent. Two copies of the filter would drift
 * into offering channels the bot cannot actually post in.
 *
 * The filter needs Scout's *effective* permissions in each channel, which the
 * gateway used to compute for us. Over REST that means three reads — the
 * guild's channels, its roles, and Scout's own member row — combined by
 * `channel-permissions.ts`. All three are TTL-cached per guild, so a picker
 * render is at most three Discord requests and usually none.
 */

import {
  DiscordChannelIdSchema,
  type DiscordChannelId,
} from "@scout-for-lol/domain/identity/discord.ts";
import { ChannelType, PermissionFlagsBits } from "discord.js";
import type { DiscordGuildId } from "@scout-for-lol/data";
import { botRest, type BotRestReader } from "#src/lib/discord/bot-rest.ts";
import type { DiscordGuildChannel } from "#src/lib/discord/bot-rest-schemas.ts";
import {
  computeChannelPermissions,
  hasPermission,
} from "#src/lib/discord/channel-permissions.ts";
import { createLogger } from "#src/logger.ts";
import configuration from "#src/configuration.ts";
import { isDevGuildOverrideGuild } from "#src/lib/discord-rest.ts";
import { designAuditDatabaseNameFromUrl } from "#src/lib/design-audit/storage.ts";

const logger = createLogger("discord-postable-channels");

export type PostableChannel = {
  id: DiscordChannelId;
  name: string;
  parentId: string | null;
  /** The category the channel sits under, for grouping it in a picker. */
  categoryName?: string;
};

export type PostableChannelDependencies = {
  readonly rest: BotRestReader;
};

function defaultDependencies(): PostableChannelDependencies {
  return { rest: botRest() };
}

/**
 * The channel types Scout can post reports into. A `Set<number>` rather than
 * enum comparisons because Discord's wire `type` is an open integer: a channel
 * kind added tomorrow must be *skipped*, not crash the picker.
 */
const POSTABLE_CHANNEL_TYPES = new Set<number>([
  ChannelType.GuildText,
  ChannelType.GuildAnnouncement,
]);

/**
 * One guild's channels plus the verdict that decides which are offerable.
 *
 * `null` when Discord says Scout is not in the guild.
 */
export type GuildChannelPostability = {
  readonly channels: readonly DiscordGuildChannel[];
  /** Whether Scout can actually post in this channel, right now. */
  readonly isPostable: (
    channel: DiscordGuildChannel,
    needsAttachments?: boolean,
  ) => boolean;
};

/**
 * Read a guild's channels and build the postability predicate over them.
 *
 * Exported because the picker is not the only surface that must apply it: the
 * tRPC channel guard has to accept exactly the channels the picker offers, and
 * a second implementation of "can Scout post here" drifts. When it did, the
 * guard checked only the channel's *type* — so every mutation accepted a
 * channel the picker had refused on permissions, and the subscription was
 * created against a channel Scout can never post in, failing silently at
 * delivery time instead of visibly at creation time.
 *
 * The permission answer needs Scout's *effective* permissions, which the
 * gateway used to compute: over REST that is three TTL-cached reads combined
 * by `channel-permissions.ts`.
 *
 * Throws {@link DiscordUpstreamError} when Discord cannot be reached, so an
 * outage is never presented as "this server has no channels".
 */
export async function readGuildChannelPostability(
  guildId: DiscordGuildId,
  dependencies: PostableChannelDependencies = defaultDependencies(),
): Promise<GuildChannelPostability | null> {
  // The loopback dev-login harness owns this disposable database. Its channel
  // fixture is shared by pickers and channel guards; deployed requests still
  // obtain their channel permissions from Discord.
  if (
    isDevGuildOverrideGuild(guildId) &&
    designAuditDatabaseNameFromUrl(configuration.databaseUrl) !== undefined
  ) {
    const channels: DiscordGuildChannel[] = [
      {
        id: "1337623164146155594",
        name: "match-reports",
        type: ChannelType.GuildText,
        parent_id: null,
        permission_overwrites: [],
      },
      {
        id: "1337623164146155595",
        name: "leaderboards",
        type: ChannelType.GuildText,
        parent_id: null,
        permission_overwrites: [],
      },
    ];
    return {
      channels,
      isPostable: (channel) =>
        channels.some((candidate) => candidate.id === channel.id),
    };
  }
  const { rest } = dependencies;
  const [channels, roles, me] = await Promise.all([
    rest.guildChannels(guildId),
    rest.guildRoles(guildId),
    rest.botMember(guildId),
  ]);
  if (channels === null || roles === null || me === null) {
    logger.warn("Discord reports Scout is not in the guild", { guildId });
    return null;
  }

  const rolePermissions = new Map(
    roles.map((role) => [role.id, role.permissions]),
  );
  return {
    channels,
    isPostable: (channel, needsAttachments = false) => {
      if (!POSTABLE_CHANNEL_TYPES.has(channel.type)) return false;
      // Only offer channels the bot can actually post in. Without this we'd
      // show channels Scout could read but never message.
      const permissions = computeChannelPermissions({
        guildId,
        // A bot can never own a guild, so the owner grant cannot apply here.
        guildOwnerId: null,
        memberId: me.user.id,
        memberRoleIds: me.roles,
        rolePermissions,
        overwrites: channel.permission_overwrites,
      });
      return (
        hasPermission(permissions, PermissionFlagsBits.ViewChannel) &&
        hasPermission(permissions, PermissionFlagsBits.SendMessages) &&
        (!needsAttachments ||
          hasPermission(permissions, PermissionFlagsBits.AttachFiles))
      );
    },
  };
}

/**
 * Text channels in `guildId` that the bot can post to, sorted by name.
 *
 * Returns `[]` when Discord says Scout is not in the guild — callers have
 * already proved installation, so that is a narrowing, not a decision. A
 * failure to reach Discord throws {@link DiscordUpstreamError} instead, so an
 * outage is never presented as "this server has no channels".
 */
export async function listPostableChannels(
  guildId: DiscordGuildId,
  dependencies: PostableChannelDependencies = defaultDependencies(),
  options: {
    /**
     * Also require Attach Files: a match or report post carries an image and
     * fails without it, though a plain message would send.
     */
    readonly needsAttachments?: boolean;
  } = {},
): Promise<PostableChannel[]> {
  const guild = await readGuildChannelPostability(guildId, dependencies);
  if (guild === null) return [];

  // Compared as a number: Discord's wire `type` is an open integer.
  const categoryType: number = ChannelType.GuildCategory;
  const categoryNames = new Map(
    guild.channels
      .filter((channel) => channel.type === categoryType)
      .map((channel) => [channel.id, channel.name]),
  );
  const postable = guild.channels
    .filter((channel) =>
      guild.isPostable(channel, options.needsAttachments ?? false),
    )
    .map((channel) => {
      const parentId = channel.parent_id ?? null;
      const categoryName =
        parentId === null ? undefined : categoryNames.get(parentId);
      return {
        id: DiscordChannelIdSchema.parse(channel.id),
        name: channel.name,
        parentId,
        ...(categoryName === undefined ? {} : { categoryName }),
      };
    });

  // Keep the response deterministic.
  postable.sort((a, b) => a.name.localeCompare(b.name));

  return postable;
}
