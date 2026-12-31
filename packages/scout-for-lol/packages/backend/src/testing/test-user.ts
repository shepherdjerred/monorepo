import type { DiscordAccountId } from "@scout-for-lol/data";
import { toAccountUser } from "#src/database/identity/account.ts";
import type { DiscordLinkedUser } from "#src/lib/account-user.ts";
import { testScoutUserId } from "#src/testing/test-ids.ts";
import { requireDiscordUser } from "#src/trpc/discord-link.ts";

export function createTestUser(discordId: DiscordAccountId): DiscordLinkedUser {
  return {
    id: testScoutUserId(discordId),
    discordId,
    discordUsername: "Test Admin",
    discordAvatar: null,
    discordAccessToken: "access",
    discordRefreshToken: "refresh",
    tokenExpiresAt: null,
    analyticsUserId: `analytics-${discordId}`,
    lastSeenAt: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
  };
}

/** A stored account as the request layer hands it to Discord-only code. */
export function linkedTestUser(
  row: Parameters<typeof toAccountUser>[0],
): DiscordLinkedUser {
  return requireDiscordUser(toAccountUser(row));
}
