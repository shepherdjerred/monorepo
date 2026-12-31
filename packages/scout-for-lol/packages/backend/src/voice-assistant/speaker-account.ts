import {
  DiscordAccountIdSchema,
  type DiscordAccountId,
  type ScoutUserId,
} from "@scout-for-lol/data";
import type { ExploreRateLimitIdentity } from "#src/explore/rate-limit.ts";
import { prisma } from "#src/database/index.ts";
import { accountKeyOfDiscord } from "#src/database/identity/account.ts";

export type ResolveAccountKey = (
  discordId: DiscordAccountId,
) => Promise<ScoutUserId>;

/** Whose allowance a speaker's audio is held against. */
export async function speakerPayer(
  speakerId: string,
  options: { readonly resolveAccountKey?: ResolveAccountKey },
): Promise<ExploreRateLimitIdentity> {
  const discordId = DiscordAccountIdSchema.parse(speakerId);
  const userId = await (options.resolveAccountKey?.(discordId) ??
    accountKeyOfDiscord(prisma, discordId));
  // They are speaking in a server, so they share one.
  return { userId, pool: "server" };
}
