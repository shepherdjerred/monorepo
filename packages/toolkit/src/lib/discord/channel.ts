import { DaemonError } from "#lib/discord/error.ts";
import type { ToolkitDiscordUserClient } from "#lib/discord/user-client.ts";
import {
  PERM_ADMINISTRATOR,
  PERM_MANAGE_GUILD,
  PERM_MANAGE_MESSAGES,
  PERM_SEND_MESSAGES,
  PERM_SEND_MESSAGES_IN_THREADS,
  PERM_USE_APPLICATION_COMMANDS,
  PERM_VIEW_CHANNEL,
  channelTypeName,
  computeChannelPermissions,
  hasPermission,
  isGuildTextChannelType,
  isThreadChannelType,
} from "@shepherdjerred/discord-user-gateway/permissions";

export async function userChannelInfo(
  client: ToolkitDiscordUserClient | null,
  channelId: string,
) {
  const user = client?.user;
  if (client === null || user == null)
    throw new DaemonError("User session is not ready");
  const channel = await client.fetchChannel(channelId);
  if (channel.guild_id === undefined || !isGuildTextChannelType(channel.type)) {
    throw new DaemonError("Guild text channels only");
  }
  const guildId = channel.guild_id;
  const [guild, member, roles] = await Promise.all([
    client.fetchGuild(guildId),
    client.fetchGuildMember(guildId, user.id),
    client.fetchGuildRoles(guildId),
  ]);
  const bitfield = computeChannelPermissions({
    ownerId: guild.owner_id,
    userId: user.id,
    guildId,
    roles,
    memberRoleIds: member.roles,
    overwrites: channel.permission_overwrites,
  });
  const mfaLevel = guild.mfa_level === 1 ? "ELEVATED" : "NONE";
  return {
    id: channel.id,
    guildId,
    name: channel.name ?? "",
    type: channelTypeName(channel.type),
    canView: hasPermission(bitfield, PERM_VIEW_CHANNEL),
    canUseApplicationCommands: hasPermission(
      bitfield,
      PERM_USE_APPLICATION_COMMANDS,
    ),
    canManageServer: hasPermission(bitfield, PERM_MANAGE_GUILD),
    canManageMessages:
      hasPermission(bitfield, PERM_MANAGE_MESSAGES) &&
      (mfaLevel !== "ELEVATED" || user.mfaEnabled),
    moderationMfaLevel: mfaLevel,
    accountMfaEnabled: user.mfaEnabled,
    administrator: hasPermission(bitfield, PERM_ADMINISTRATOR),
    memberPermissions: bitfield.toString(),
    canSend: hasPermission(
      bitfield,
      isThreadChannelType(channel.type)
        ? PERM_SEND_MESSAGES_IN_THREADS
        : PERM_SEND_MESSAGES,
    ),
    slowmodeSeconds: channel.rate_limit_per_user ?? 0,
  };
}
