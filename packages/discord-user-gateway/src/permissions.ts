export const PERM_MANAGE_GUILD = 1n << 5n;
export const PERM_ADMINISTRATOR = 1n << 3n;
export const PERM_VIEW_CHANNEL = 1n << 10n;
export const PERM_SEND_MESSAGES = 1n << 11n;
export const PERM_MANAGE_MESSAGES = 1n << 13n;
export const PERM_USE_APPLICATION_COMMANDS = 1n << 31n;
export const PERM_SEND_MESSAGES_IN_THREADS = 1n << 38n;

const ALL_PERMISSIONS = (1n << 46n) - 1n;

type PermissionOverwrite = {
  readonly id: string;
  readonly type: number;
  readonly allow: string;
  readonly deny: string;
};

type GuildRolePermissions = {
  readonly id: string;
  readonly permissions: string;
};

export function computeChannelPermissions(params: {
  readonly ownerId: string;
  readonly userId: string;
  readonly guildId: string;
  readonly roles: readonly GuildRolePermissions[];
  readonly memberRoleIds: readonly string[];
  readonly overwrites: readonly PermissionOverwrite[];
}): bigint {
  if (params.ownerId === params.userId) {
    return ALL_PERMISSIONS;
  }

  const roleMap = new Map(
    params.roles.map((role) => [role.id, BigInt(role.permissions)]),
  );
  let perms = roleMap.get(params.guildId) ?? 0n;
  for (const roleId of params.memberRoleIds) {
    perms = perms | (roleMap.get(roleId) ?? 0n);
  }
  if ((perms & PERM_ADMINISTRATOR) !== 0n) {
    return ALL_PERMISSIONS;
  }

  const everyoneOverwrite = params.overwrites.find(
    (overwrite) => overwrite.id === params.guildId,
  );
  if (everyoneOverwrite !== undefined) {
    perms =
      (perms & ~BigInt(everyoneOverwrite.deny)) |
      BigInt(everyoneOverwrite.allow);
  }

  let roleAllow = 0n;
  let roleDeny = 0n;
  const memberRoles = new Set(params.memberRoleIds);
  for (const overwrite of params.overwrites) {
    if (memberRoles.has(overwrite.id)) {
      const allow = BigInt(overwrite.allow);
      const deny = BigInt(overwrite.deny);
      roleAllow = roleAllow | allow;
      roleDeny = roleDeny | deny;
    }
  }
  perms = (perms & ~roleDeny) | roleAllow;

  const memberOverwrite = params.overwrites.find(
    (overwrite) => overwrite.id === params.userId,
  );
  if (memberOverwrite !== undefined) {
    perms =
      (perms & ~BigInt(memberOverwrite.deny)) | BigInt(memberOverwrite.allow);
  }
  return perms;
}

export function hasPermission(bitfield: bigint, flag: bigint): boolean {
  return (bitfield & flag) === flag;
}

const CHANNEL_TYPE_NAMES: Readonly<Record<number, string>> = {
  0: "GUILD_TEXT",
  1: "DM",
  2: "GUILD_VOICE",
  3: "GROUP_DM",
  4: "GUILD_CATEGORY",
  5: "GUILD_NEWS",
  10: "GUILD_NEWS_THREAD",
  11: "GUILD_PUBLIC_THREAD",
  12: "GUILD_PRIVATE_THREAD",
  13: "GUILD_STAGE_VOICE",
  15: "GUILD_FORUM",
  16: "GUILD_MEDIA",
};

const TEXT_CHANNEL_TYPES = new Set([0, 5, 10, 11, 12]);
const PRIVATE_CHANNEL_TYPES = new Set([1, 3]);
const THREAD_CHANNEL_TYPES = new Set([10, 11, 12]);
const VOICE_CHANNEL_TYPES = new Set([2, 13]);

export function channelTypeName(type: number): string {
  return CHANNEL_TYPE_NAMES[type] ?? String(type);
}

export function isGuildTextChannelType(type: number): boolean {
  return TEXT_CHANNEL_TYPES.has(type);
}

export function isPrivateChannelType(type: number): boolean {
  return PRIVATE_CHANNEL_TYPES.has(type);
}

export function isThreadChannelType(type: number): boolean {
  return THREAD_CHANNEL_TYPES.has(type);
}

export function isVoiceChannelType(type: number): boolean {
  return VOICE_CHANNEL_TYPES.has(type);
}
