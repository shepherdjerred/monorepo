import type { DiscordAccountId } from "@scout-for-lol/data";
import type { UnscopedPrismaClient } from "#src/database/tenancy/unscoped.ts";
import { testScoutUserId } from "#src/testing/test-ids.ts";

/**
 * Clear challenge persistence tables and seed a test owner user so
 * challenge integration tests share one cleanup sequence.
 */
export async function resetChallengeTestTables(
  db: UnscopedPrismaClient,
  owner: {
    readonly discordId: DiscordAccountId;
    readonly discordUsername: string;
  },
): Promise<void> {
  await db.challengeActiveRun.deleteMany();
  await db.challengeRun.deleteMany();
  await db.challengeDraft.deleteMany();
  await db.challengeTemplateVersion.deleteMany();
  await db.challengeTemplate.deleteMany();
  await db.account.deleteMany();
  await db.player.deleteMany();
  await db.user.deleteMany();
  await db.user.create({
    data: {
      id: testScoutUserId(owner.discordId),
      discordIdentity: { create: { discordUserId: owner.discordId } },
      discordUsername: owner.discordUsername,
    },
  });
}
