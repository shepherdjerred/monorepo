import type { DiscordAccountId } from "@scout-for-lol/domain/identity/discord.ts";
import {
  type ScoutUserId,
  ScoutUserIdSchema,
} from "@scout-for-lol/domain/identity/brands.ts";
import type { DevPersonaName } from "#src/configuration/dev-persona.ts";

/**
 * The account key a development user gets: stable for one Discord ID and never
 * equal to it, so code that mixes the two up fails locally instead of only for
 * people without Discord.
 */
export function devAccountId(
  person: DiscordAccountId | DevPersonaName,
): ScoutUserId {
  const digest = new Bun.CryptoHasher("sha256").update(person).digest("hex");
  return ScoutUserIdSchema.parse(`u_${digest.slice(0, 32)}`);
}
