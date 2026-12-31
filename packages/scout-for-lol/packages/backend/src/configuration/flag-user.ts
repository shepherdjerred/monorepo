import { z } from "zod";
import type { DiscordAccountId, ScoutUserId } from "@scout-for-lol/data";

/** The account key of someone who has no Discord ID. */
const DiscordlessUserIdSchema = z
  .string()
  .regex(/^u_[0-9a-f]{32}$/u)
  .brand<"DiscordlessUserId">();

/**
 * One person in a flag or limit rule: their Discord ID when they have one,
 * otherwise their account key. Rules list Discord IDs, so an account key is
 * not accepted here by itself; it would silently miss a rule about someone
 * whose Discord ID differs from it. Use {@link flagUserOf}.
 */
export type FlagUser =
  | DiscordAccountId
  | z.infer<typeof DiscordlessUserIdSchema>;

export function flagUserOf(account: {
  readonly id: ScoutUserId;
  readonly discordId: DiscordAccountId | null;
}): FlagUser {
  return account.discordId ?? DiscordlessUserIdSchema.parse(account.id);
}
