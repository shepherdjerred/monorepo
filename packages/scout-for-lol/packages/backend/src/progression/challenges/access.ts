import type { DiscordAccountId, ScoutUserId } from "@scout-for-lol/data";
import { flagUserOf } from "#src/configuration/flag-user.ts";
import { isPolicyEnabled } from "#src/configuration/flags.ts";
import {
  createAuthorizedGuildScope,
  type AuthorizedGuildScope,
  type OwnedRiotAccount,
} from "#src/database/tenancy/scope.ts";
import type { AccountUser, DiscordLinkedUser } from "#src/lib/account-user.ts";
import { fetchUserGuildsForRequest } from "#src/trpc/discord-upstream.ts";

/** The user's current guilds, when challenge runs are on in at least one. */
export async function resolveAuthorizedChallengeGuildScope(
  user: DiscordLinkedUser,
): Promise<AuthorizedGuildScope | null> {
  const guilds = await fetchUserGuildsForRequest(user);
  const guildIds = guilds.map((guild) => guild.id);
  const decisions = await Promise.all(
    guildIds.map((guildId) =>
      isPolicyEnabled("challenge_runs_enabled", { server: guildId }),
    ),
  );
  if (!decisions.some(Boolean)) {
    return null;
  }
  return createAuthorizedGuildScope(user, guildIds);
}

/**
 * Whether challenges are on for a person who shares no server. Challenges are
 * switched on per server, so without one it takes the flag naming the person.
 */
export async function personalChallengesEnabled(person: {
  readonly id: ScoutUserId;
  readonly discordId: DiscordAccountId | null;
}): Promise<boolean> {
  return await isPolicyEnabled("challenge_runs_enabled", {
    user: flagUserOf(person),
  });
}

/** The scope of someone who shares no server: their own Riot accounts. */
export async function resolvePersonalChallengeScope(
  user: AccountUser,
  ownAccounts: readonly OwnedRiotAccount[],
): Promise<AuthorizedGuildScope | null> {
  return (await personalChallengesEnabled(user))
    ? createAuthorizedGuildScope(user, [], ownAccounts)
    : null;
}
