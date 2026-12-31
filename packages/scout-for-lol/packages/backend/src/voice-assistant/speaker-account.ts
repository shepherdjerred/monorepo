import {
  DiscordAccountIdSchema,
  type DiscordAccountId,
  type ScoutUserId,
} from "@scout-for-lol/data";
import { prisma } from "#src/database/index.ts";
import { accountKeyOfDiscord } from "#src/database/identity/account.ts";

export type ResolveAccountKey = (
  discordId: DiscordAccountId,
) => Promise<ScoutUserId>;

/** Whose allowance a speaker's audio is held against. */
export async function speakerAccountKey(
  speakerId: string,
  options: { readonly resolveAccountKey?: ResolveAccountKey },
): Promise<ScoutUserId> {
  const discordId = DiscordAccountIdSchema.parse(speakerId);
  return await (options.resolveAccountKey?.(discordId) ??
    accountKeyOfDiscord(prisma, discordId));
}
