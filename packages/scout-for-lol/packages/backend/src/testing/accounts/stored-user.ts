import type { DiscordAccountId } from "@scout-for-lol/data";
import type { User } from "#generated/prisma/client/index.js";
import type { Db } from "#src/database/index.ts";
import { testScoutUserId } from "#src/testing/test-ids.ts";

/** Store a Discord person's account under a key that is not their Discord ID. */
export async function storeTestUser(
  db: Pick<Db, "user">,
  discordId: DiscordAccountId,
  discordUsername = "test-user",
): Promise<User> {
  const id = testScoutUserId(discordId);
  return await db.user.upsert({
    where: { id },
    create: {
      id,
      discordIdentity: { create: { discordUserId: discordId } },
      discordUsername,
    },
    update: {},
  });
}
