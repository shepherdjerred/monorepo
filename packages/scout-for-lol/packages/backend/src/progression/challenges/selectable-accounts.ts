import { createHash } from "node:crypto";
import {
  AccountIdSchema,
  OwnAccountRefSchema,
  type LeaguePuuid,
  type OwnAccountRef,
  type SelectableAccountId,
} from "@scout-for-lol/data";
import { playersLinkedTo } from "#src/database/identity/account.ts";
import type { ExtendedPrismaClient } from "#src/database/index.ts";
import {
  authorizedGuildsWhere,
  MULTI_GUILD_SERVER_ORDER,
} from "#src/database/tenancy/prisma.ts";
import type {
  AuthorizedGuildScope,
  OwnedRiotAccount,
} from "#src/database/tenancy/scope.ts";

export type SelectedChallengeAccount = {
  accountId: SelectableAccountId;
  puuid: LeaguePuuid;
  alias: string;
};

export function ownAccountRef(puuid: LeaguePuuid): OwnAccountRef {
  const digest = createHash("sha256").update(puuid).digest("hex");
  return OwnAccountRefSchema.parse(`own_${digest.slice(0, 32)}`);
}

function riotId(account: OwnedRiotAccount): string {
  return `${account.gameName}#${account.tagLine}`;
}

/** Every Riot account the person may enter: their servers' rows, or their own. */
export async function listSelectableAccounts(
  db: ExtendedPrismaClient,
  scope: AuthorizedGuildScope,
) {
  const players = await db.player.findMany({
    where: authorizedGuildsWhere(scope, playersLinkedTo(scope.discordId)),
    orderBy: [{ alias: "asc" }, ...MULTI_GUILD_SERVER_ORDER],
    include: { accounts: { orderBy: { alias: "asc" } } },
  });
  return [
    ...players.flatMap((player) =>
      player.accounts.map((account) => ({
        id: AccountIdSchema.parse(account.id),
        puuid: account.puuid,
        accountAlias: account.alias,
        playerAlias: player.alias,
        guildId: player.serverId,
      })),
    ),
    ...scope.ownAccounts.map((account) => ({
      id: ownAccountRef(account.puuid),
      puuid: account.puuid,
      accountAlias: riotId(account),
      playerAlias: riotId(account),
      guildId: null,
    })),
  ];
}

/**
 * The accounts behind a person's choice. One that is not theirs, or that a
 * server they left still lists as theirs, is refused with the whole choice.
 */
export async function selectOwnedAccounts(
  db: ExtendedPrismaClient,
  scope: AuthorizedGuildScope,
  accountIds: readonly SelectableAccountId[],
): Promise<SelectedChallengeAccount[]> {
  if (new Set(accountIds).size !== accountIds.length) {
    throw new Error("A challenge cannot select an account twice");
  }
  const rowIds = accountIds.filter((id) => typeof id === "number");
  const rows =
    rowIds.length === 0
      ? []
      : await db.account.findMany({
          where: authorizedGuildsWhere(scope, {
            id: { in: rowIds },
            player: playersLinkedTo(scope.discordId),
          }),
        });
  const accounts = [
    ...rows.map((account) => ({
      accountId: AccountIdSchema.parse(account.id),
      puuid: account.puuid,
      alias: account.alias,
    })),
    ...scope.ownAccounts.flatMap((account) => {
      const accountId = ownAccountRef(account.puuid);
      return accountIds.includes(accountId)
        ? [{ accountId, puuid: account.puuid, alias: riotId(account) }]
        : [];
    }),
  ];
  if (accounts.length !== accountIds.length) {
    throw new Error(
      "Every selected Riot account must belong to the signed-in user",
    );
  }
  return accounts;
}
