import type { DiscordAccountId } from "@scout-for-lol/data";
import { testScoutUserId } from "#src/testing/test-ids.ts";

/** The one stored row, if it is the one asked for. */
async function only<T>(asked: string, stored: string, row: T): Promise<T> {
  if (asked !== stored) throw new Error(`No such row: ${asked}`);
  return await Promise.resolve(row);
}

/**
 * `prisma.$transaction` for a test whose database holds one linked account.
 * Asking for anyone else, or by the wrong one of the two IDs, fails.
 */
export function accountTransaction(discordUserId: DiscordAccountId) {
  const user = { id: testScoutUserId(discordUserId) };
  const tx = {
    user: {
      update: (query: { where: { id: string } }) =>
        only(query.where.id, user.id, user),
    },
    discordIdentity: {
      createMany: (query: {
        data: readonly { discordUserId: string; userId: string }[];
      }) =>
        only(
          query.data
            .map((row) => `${row.discordUserId}=${row.userId}`)
            .join(","),
          `${discordUserId}=${user.id}`,
          { count: 0 },
        ),
      findUnique: (query: { where: { discordUserId: string } }) =>
        only(query.where.discordUserId, discordUserId, {
          user,
          userId: user.id,
        }),
    },
  };
  return async (run: (client: typeof tx) => Promise<unknown>) => await run(tx);
}
