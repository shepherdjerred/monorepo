import type { DiscordAccountId } from "@scout-for-lol/domain/identity/discord.ts";
import type { User } from "#generated/prisma/client/index.js";

/** A signed-in person. `discordId` is null until they link Discord. */
export type AccountUser = User & {
  readonly discordId: DiscordAccountId | null;
};

/** A signed-in person Scout can also look up on Discord. */
export type DiscordLinkedUser = AccountUser & {
  readonly discordId: DiscordAccountId;
};
