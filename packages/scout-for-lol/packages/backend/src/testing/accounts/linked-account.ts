import type { DiscordAccountId } from "@scout-for-lol/data";
import { testScoutUserId } from "#src/testing/test-ids.ts";

/** A stored account as a mocked query returns it, under a key of its own. */
export function linkedAccountRow(discordUserId: DiscordAccountId) {
  return {
    id: testScoutUserId(discordUserId),
    discordIdentity: { discordUserId },
  };
}
