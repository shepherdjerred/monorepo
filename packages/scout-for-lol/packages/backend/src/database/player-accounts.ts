import {
  type DiscordGuildId,
  type LeaguePuuid,
  type PlayerConfigEntry,
  LeagueAccountSchema,
  DiscordAccountIdSchema,
} from "@scout-for-lol/data";
import { createLogger } from "#src/logger.ts";
import { prisma, type ExtendedPrismaClient } from "#src/database/index.ts";
import {
  createGuildTrackedRoster,
  type GuildTrackedRoster,
  type PollableRiotAccount,
} from "#src/database/tenancy/scope.ts";
import {
  unscopedPrisma,
  type UnscopedPrismaClient,
} from "#src/database/tenancy/unscoped.ts";

const logger = createLogger("database");

export type PlayerAccountWithState = {
  config: PlayerConfigEntry;
  lastMatchTime: Date | undefined;
  lastCheckedAt: Date | undefined;
};

type AccountStateClient = Pick<UnscopedPrismaClient, "player">;
type TenantAccountStateClient = Pick<ExtendedPrismaClient, "player">;

function mapAccountRowsToConfigs(
  accounts: readonly {
    puuid: LeaguePuuid;
    region: string;
    player: { alias: string; discordId: string | null };
  }[],
): PlayerConfigEntry[] {
  return accounts.map((account) => ({
    alias: account.player.alias,
    league: {
      leagueAccount: LeagueAccountSchema.parse({
        puuid: account.puuid,
        region: account.region,
      }),
    },
    discordAccount: {
      id:
        account.player.discordId === null
          ? undefined
          : DiscordAccountIdSchema.parse(account.player.discordId),
    },
  }));
}

function mapPlayersToAccountStates(
  players: readonly {
    alias: string;
    discordId: string | null;
    accounts: readonly {
      puuid: LeaguePuuid;
      region: string;
      lastMatchTime: Date | null;
      lastCheckedAt: Date | null;
    }[];
  }[],
): PlayerAccountWithState[] {
  return players.flatMap((player): PlayerAccountWithState[] =>
    player.accounts.map((account): PlayerAccountWithState => {
      const leagueAccount = LeagueAccountSchema.parse({
        puuid: account.puuid,
        region: account.region,
      });

      const config: PlayerConfigEntry = {
        alias: player.alias,
        league: {
          leagueAccount,
        },
        discordAccount: {
          id:
            player.discordId === null
              ? undefined
              : DiscordAccountIdSchema.parse(player.discordId),
        },
      };

      return {
        config,
        lastMatchTime: account.lastMatchTime ?? undefined,
        lastCheckedAt: account.lastCheckedAt ?? undefined,
      };
    }),
  );
}

/**
 * The configs behind a FIXED set of PUUIDs, with no live-guild filter.
 *
 * `getAccountsWithState` narrows by `getActiveServerIds()`, which is a read of
 * the Discord gateway's guild cache and therefore answers differently in
 * different processes. Its own doc calls the unfiltered fallback "more work,
 * never the wrong work", and for the polling filter it was written for that is
 * true: widening the set only costs effort. It is exactly false wherever a
 * match's already-recorded roster is being rebuilt, or a detected game's
 * audience resolved, because there the filter NARROWS, so a gateway-owning
 * worker does less work and the wrong work.
 *
 * This lookup takes the PUUIDs as given and answers the same way in every
 * process. Without `serverId`, one entry per `Account` row is returned, as
 * `getAccountsWithState` also returns, so a PUUID registered in several guilds
 * yields several configs. Pass `serverId` when building a guild-facing
 * notification so only that Discord server's tracked players and aliases are
 * included (`Account` is unique on `(serverId, puuid)`). Ordered so two runs
 * over the same rows agree.
 */
export async function getAccountConfigsByPuuids(
  puuids: readonly LeaguePuuid[],
  prismaClient: Pick<UnscopedPrismaClient, "account"> = unscopedPrisma,
  serverId?: DiscordGuildId,
): Promise<PlayerConfigEntry[]> {
  if (puuids.length === 0) return [];
  const accounts = await prismaClient.account.findMany({
    where: {
      puuid: { in: [...puuids] },
      ...(serverId === undefined ? {} : { serverId }),
    },
    include: { player: true },
    orderBy: [{ puuid: "asc" }, { id: "asc" }],
  });
  return mapAccountRowsToConfigs(accounts);
}

/**
 * Resolve the branded tracked-player roster for ONE Discord guild over a fixed
 * set of PUUIDs.
 *
 * `guildId` is required so guild-facing notifications and reports can never
 * silently widen to cross-server accounts or aliases.
 */
export async function getGuildTrackedRoster(
  guildId: DiscordGuildId,
  puuids: readonly LeaguePuuid[],
  prismaClient: Pick<ExtendedPrismaClient, "account"> = prisma,
): Promise<GuildTrackedRoster> {
  if (puuids.length === 0) {
    return createGuildTrackedRoster(guildId, []);
  }
  const accounts = await prismaClient.account.findMany({
    where: {
      puuid: { in: [...puuids] },
      serverId: guildId,
    },
    include: { player: true },
    orderBy: [{ puuid: "asc" }, { id: "asc" }],
  });
  return createGuildTrackedRoster(guildId, mapAccountRowsToConfigs(accounts));
}

/**
 * Resolve every tracked account belonging to ONE Discord guild as a branded
 * `GuildTrackedRoster` (used by guild-scoped prematch notification preparation).
 */
export async function getGuildAccountConfigs(
  guildId: DiscordGuildId,
  prismaClient: TenantAccountStateClient = prisma,
): Promise<GuildTrackedRoster> {
  const players = await prismaClient.player.findMany({
    where: { serverId: guildId },
    include: { accounts: true },
  });
  const accounts = mapPlayersToAccountStates(players);
  return createGuildTrackedRoster(
    guildId,
    accounts.map((account) => account.config),
  );
}

/** The earlier of two check times; a row that was never checked wins. */
function earliestCheck(
  left: Date | undefined,
  right: Date | undefined,
): Date | undefined {
  if (left === undefined || right === undefined) return undefined;
  return right.getTime() < left.getTime() ? right : left;
}

/**
 * Return every tracked Riot account deduplicated by PUUID for global polling,
 * prematch discovery, and S3 backfill.
 *
 * Intentionally carries NO guild-private `alias` or `playerId`: each entry
 * contains only the global Riot identity (`puuid`, `region`), the sorted
 * `serverIds` tracking it, and merged polling cursor timestamps (earliest
 * `lastCheckedAt` and `lastLiveCheckedAt` so polling never starves, latest
 * `lastMatchTime`).
 */
export async function getPollableRiotAccounts(
  prismaClient: Pick<UnscopedPrismaClient, "account"> = unscopedPrisma,
  activeServerIds?: ReadonlySet<string>,
): Promise<PollableRiotAccount[]> {
  const rows = await prismaClient.account.findMany({
    ...(activeServerIds
      ? { where: { serverId: { in: [...activeServerIds] } } }
      : {}),
    select: {
      puuid: true,
      region: true,
      serverId: true,
      lastMatchTime: true,
      lastCheckedAt: true,
      lastLiveCheckedAt: true,
    },
    orderBy: [{ puuid: "asc" }, { serverId: "asc" }, { id: "asc" }],
  });

  const byPuuid = new Map<
    LeaguePuuid,
    {
      puuid: LeaguePuuid;
      region: PollableRiotAccount["region"];
      serverIds: Set<DiscordGuildId>;
      lastMatchTime: Date | undefined;
      lastCheckedAt: Date | undefined;
      lastLiveCheckedAt: Date | undefined;
    }
  >();

  for (const row of rows) {
    const leagueAccount = LeagueAccountSchema.parse({
      puuid: row.puuid,
      region: row.region,
    });
    const existing = byPuuid.get(leagueAccount.puuid);
    const rowLastMatch = row.lastMatchTime ?? undefined;
    const rowLastChecked = row.lastCheckedAt ?? undefined;
    const rowLastLiveChecked = row.lastLiveCheckedAt ?? undefined;
    if (existing === undefined) {
      byPuuid.set(leagueAccount.puuid, {
        puuid: leagueAccount.puuid,
        region: leagueAccount.region,
        serverIds: new Set([row.serverId]),
        lastMatchTime: rowLastMatch,
        lastCheckedAt: rowLastChecked,
        lastLiveCheckedAt: rowLastLiveChecked,
      });
      continue;
    }
    existing.serverIds.add(row.serverId);
    if (
      rowLastMatch !== undefined &&
      (existing.lastMatchTime === undefined ||
        rowLastMatch.getTime() > existing.lastMatchTime.getTime())
    ) {
      existing.lastMatchTime = rowLastMatch;
    }
    existing.lastCheckedAt = earliestCheck(
      existing.lastCheckedAt,
      rowLastChecked,
    );
    existing.lastLiveCheckedAt = earliestCheck(
      existing.lastLiveCheckedAt,
      rowLastLiveChecked,
    );
  }

  return [...byPuuid.values()].map((entry) => ({
    puuid: entry.puuid,
    region: entry.region,
    serverIds: [...entry.serverIds].toSorted((left, right) =>
      left.localeCompare(right),
    ),
    lastMatchTime: entry.lastMatchTime,
    lastCheckedAt: entry.lastCheckedAt,
    lastLiveCheckedAt: entry.lastLiveCheckedAt,
  }));
}

/**
 * Get all player accounts with their runtime state for polling.
 * Includes lastMatchTime and lastCheckedAt to determine polling intervals.
 *
 * @param prismaClient - Prisma client instance
 * @returns Array of player accounts with their polling state
 */
export async function getAccountsWithState(
  prismaClient: AccountStateClient = unscopedPrisma,
  activeServerIds?: Set<string>,
): Promise<PlayerAccountWithState[]> {
  logger.info("🔍 Fetching all player accounts with state");

  try {
    const startTime = Date.now();

    // When a set of active guild ids is provided, only poll players whose guild
    // the bot is still a member of - this avoids burning Riot API calls on
    // guilds the bot has been removed from. Callers must omit this (rather than
    // pass an empty set) when the client is not ready, so polling is not skipped
    // wholesale during startup/outages.
    const players = await prismaClient.player.findMany({
      ...(activeServerIds
        ? { where: { serverId: { in: [...activeServerIds] } } }
        : {}),
      include: {
        accounts: true,
      },
    });

    const queryTime = Date.now() - startTime;
    logger.info(
      `📊 Found ${players.length.toString()} players in ${queryTime.toString()}ms`,
    );

    const result = mapPlayersToAccountStates(players);

    logger.info(
      `📋 Returning ${result.length.toString()} player account entries with state`,
    );

    return result;
  } catch (error) {
    logger.error("❌ Error fetching player accounts with state:", error);
    throw error;
  }
}
