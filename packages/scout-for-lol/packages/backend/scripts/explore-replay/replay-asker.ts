import {
  type DiscordAccountId,
  DiscordAccountIdSchema,
  type ScoutUserId,
} from "@scout-for-lol/data";
import { prisma } from "#src/database/index.ts";
import {
  accountKeyOfDiscord,
  requireDiscordIdOfAccount,
} from "#src/database/identity/account.ts";

type ReplayAsker = {
  readonly ownerId: ScoutUserId;
  readonly requesterId: DiscordAccountId;
};

/** Who a replayed turn runs as: the account and the Discord person it is. */
export const replayAsker = {
  async ofAccount(ownerId: ScoutUserId): Promise<ReplayAsker> {
    return {
      ownerId,
      requesterId: await requireDiscordIdOfAccount(prisma, ownerId),
    };
  },
  async ofDiscordId(discordId: string): Promise<ReplayAsker> {
    const requesterId = DiscordAccountIdSchema.parse(discordId);
    return {
      ownerId: await accountKeyOfDiscord(prisma, requesterId),
      requesterId,
    };
  },
};
