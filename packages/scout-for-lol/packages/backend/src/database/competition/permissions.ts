import type { DiscordAccountId, DiscordGuildId } from "@scout-for-lol/data";
import type { PermissionsBitField } from "discord.js";
import { PermissionFlagsBits } from "discord.js";
import type { ExtendedPrismaClient } from "#src/database/index.ts";

// ============================================================================
// Permission Check Result
// ============================================================================

export type PermissionCheckResult = {
  allowed: boolean;
  reason?: string;
};

// ============================================================================
// Database Permission Functions
// ============================================================================

/**
 * Check a raw `"resource:action"` permission key (the RBAC catalog form used by
 * the web surface). Lets the Discord-command checks honor a web-granted role
 * without depending on the legacy {@link PermissionType} enum.
 */
async function hasPermissionKey(
  prisma: ExtendedPrismaClient,
  serverId: DiscordGuildId,
  userId: DiscordAccountId,
  key: string,
): Promise<boolean> {
  const record = await prisma.serverPermission.findUnique({
    where: {
      serverId_discordUserId_permission: {
        serverId,
        discordUserId: userId,
        permission: key,
      },
    },
  });
  return record !== null;
}

// ============================================================================
// Competition Creation Permission Check
// ============================================================================

/**
 * Mirrors the dashboard's `guildProcedure("subscriptions", "read")` gate: a
 * guild's Discord administrator is Scout's root, and everyone else needs an
 * explicit grant. Tracked aliases and their destination channels are
 * server-configuration data, so an ungranted member must not read them.
 *
 * There is no legacy {@link PermissionType} equivalent to fall back on — the
 * RBAC key is the only grant that opens this up.
 */
export async function canListSubscriptions(
  prisma: ExtendedPrismaClient,
  serverId: DiscordGuildId,
  userId: DiscordAccountId,
  memberPermissions: Readonly<PermissionsBitField>,
): Promise<PermissionCheckResult> {
  if (memberPermissions.has(PermissionFlagsBits.Administrator)) {
    return { allowed: true };
  }

  if (
    !(await hasPermissionKey(prisma, serverId, userId, "subscriptions:read"))
  ) {
    return {
      allowed: false,
      reason:
        "You do not have permission to view this server's tracked players. Ask a server admin to grant you subscription access.",
    };
  }

  return { allowed: true };
}
