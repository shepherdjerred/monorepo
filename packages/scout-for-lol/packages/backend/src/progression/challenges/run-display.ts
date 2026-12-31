import type { LeaguePuuid, SelectableAccountId } from "@scout-for-lol/data";
import type { ExtendedPrismaClient } from "#src/database/index.ts";
import { authorizedGuildsWhere } from "#src/database/tenancy/prisma.ts";
import type { AuthorizedGuildScope } from "#src/database/tenancy/scope.ts";

export type SelectedRunAccount = {
  readonly accountId: SelectableAccountId;
  readonly puuid: LeaguePuuid;
  readonly alias: string;
};

/**
 * Resolve non-owner display labels for challenge run accounts: show the
 * guild-local alias only when the account belongs to a Discord server shared
 * with the viewer; otherwise show the public canonical Riot ID (`gameName#tagLine`).
 */
export async function resolveNonOwnerAccountDisplayNames(
  db: ExtendedPrismaClient,
  viewerScope: AuthorizedGuildScope,
  accounts: readonly SelectedRunAccount[],
): Promise<ReadonlyMap<SelectableAccountId, string>> {
  const accountIds = [
    ...new Set(
      accounts
        .map((account) => account.accountId)
        .filter((id) => typeof id === "number"),
    ),
  ];
  const puuids = [...new Set(accounts.map((a) => a.puuid))];
  const [sharedAccounts, indexedSummoners, preferences] = await Promise.all([
    accountIds.length === 0
      ? []
      : db.account.findMany({
          where: authorizedGuildsWhere(viewerScope, {
            id: { in: accountIds },
          }),
          select: { id: true, alias: true },
        }),
    puuids.length === 0
      ? []
      : db.summonerIndex.findMany({
          where: { puuid: { in: puuids } },
          select: { puuid: true, gameName: true, tagLine: true },
        }),
    puuids.length === 0
      ? []
      : db.riotAccountPreference.findMany({
          where: { puuid: { in: puuids } },
          select: { puuid: true, gameName: true, tagLine: true },
        }),
  ]);
  const sharedAliasById = new Map<SelectableAccountId, string>(
    sharedAccounts.map((account) => [account.id, account.alias]),
  );
  const riotIdByPuuid = new Map<string, string>();
  for (const pref of preferences) {
    riotIdByPuuid.set(pref.puuid, `${pref.gameName}#${pref.tagLine}`);
  }
  for (const summoner of indexedSummoners) {
    riotIdByPuuid.set(
      summoner.puuid,
      `${summoner.gameName}#${summoner.tagLine}`,
    );
  }
  const labels = new Map<SelectableAccountId, string>();
  for (const account of accounts) {
    const sharedAlias = sharedAliasById.get(account.accountId);
    labels.set(
      account.accountId,
      sharedAlias ?? riotIdByPuuid.get(account.puuid) ?? "Linked Riot account",
    );
  }
  return labels;
}
