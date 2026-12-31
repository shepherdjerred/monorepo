import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { asDiscordLinked } from "#src/database/identity/account.ts";
import type { AccountUser, DiscordLinkedUser } from "#src/lib/account-user.ts";

/**
 * Attached to a FORBIDDEN raised because the account has no Discord. The error
 * formatter turns it into `error.data.discordLinkRequired`, which is what the
 * app reads to offer linking Discord instead of a dead end.
 */
export const DiscordLinkRequiredCauseSchema = z.object({
  discordLinkRequired: z.literal(true),
});
type DiscordLinkRequiredCause = z.infer<typeof DiscordLinkRequiredCauseSchema>;

/** Narrow an account to one with a Discord ID, or refuse with "link Discord". */
export function requireDiscordUser(user: AccountUser): DiscordLinkedUser {
  const linked = asDiscordLinked(user);
  if (linked !== null) return linked;
  const cause: DiscordLinkRequiredCause = { discordLinkRequired: true };
  throw new TRPCError({
    code: "FORBIDDEN",
    message: "Link your Discord account to use this.",
    cause,
  });
}
