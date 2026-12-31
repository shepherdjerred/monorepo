import { TRPCError } from "@trpc/server";
import { DiscordGuildIdSchema } from "@scout-for-lol/data";
import type { DiscordLinkedUser } from "#src/lib/account-user.ts";
import { isPolicyEnabled } from "#src/configuration/flags.ts";
import {
  createAuthorizedGuildScope,
  type AuthorizedGuildScope,
} from "#src/database/tenancy/scope.ts";
import { fetchUserGuildsForRequest } from "#src/trpc/discord-upstream.ts";

async function resolveAuthorizedChallengeGuildScope(
  user: DiscordLinkedUser,
): Promise<AuthorizedGuildScope | null> {
  const guilds = await fetchUserGuildsForRequest(user);
  const guildIds = guilds.map((guild) => DiscordGuildIdSchema.parse(guild.id));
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
 * Challenge templates are global, but rollout remains guild-scoped. A signed-in
 * user may use the global surface when at least one of their current Discord
 * guilds has challenge runs enabled.
 *
 * Returns a branded {@link AuthorizedGuildScope} containing the user's current
 * Discord guilds so downstream Challenge queries cannot silently widen across
 * every server in the database.
 */
export async function assertChallengeRunsEnabled(
  user: DiscordLinkedUser,
): Promise<AuthorizedGuildScope> {
  const scope = await resolveAuthorizedChallengeGuildScope(user);
  if (scope !== null) {
    return scope;
  }
  throw new TRPCError({
    code: "NOT_FOUND",
    message: "Challenge runs are unavailable",
  });
}

export async function challengeRunsEnabled(
  user: DiscordLinkedUser,
): Promise<boolean> {
  return (await resolveAuthorizedChallengeGuildScope(user)) !== null;
}
