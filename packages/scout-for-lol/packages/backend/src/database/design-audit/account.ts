import type { DiscordAccountId, ScoutUserId } from "@scout-for-lol/data";
import type { PrismaClient } from "#generated/prisma/client/index.js";
import { devAccountId } from "#src/database/identity/dev-account.ts";

/** The account the audit's dev login signs in to. */
export async function seedDesignAuditAccount(
  prisma: PrismaClient,
  discordId: DiscordAccountId,
): Promise<ScoutUserId> {
  const discordUsername = "Design Audit User";
  const { id } = await prisma.user.upsert({
    where: { id: devAccountId(discordId) },
    update: { discordUsername },
    create: {
      id: devAccountId(discordId),
      discordIdentity: { create: { discordUserId: discordId } },
      discordUsername,
    },
  });
  return id;
}
