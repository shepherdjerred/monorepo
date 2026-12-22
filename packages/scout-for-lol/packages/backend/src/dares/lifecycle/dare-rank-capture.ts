import {
  unscopedPrisma,
  type UnscopedPrismaClient,
} from "#src/database/tenancy/unscoped.ts";
import {
  getLatestRankBefore,
  saveMatchRankHistory,
} from "#src/league/model/rank-history.ts";
import { getRankByPuuid } from "#src/league/model/rank.ts";
import {
  canonicalMatchCreatedAt,
  DareContractSchema,
  rankForQueue,
  resolveQueueTypeFromGame,
  type LeaguePuuid,
  type Player,
  type PlayerConfigEntry,
  type Rank,
  type Ranks,
  type Region,
  type CanonicalMatch,
  canonicalMatchTournamentCode,
} from "@scout-for-lol/data";

export type PostmatchRankChanges = ReadonlyMap<
  string,
  { before: Rank | undefined; after: Rank | undefined }
>;

export type DareRankCaptureDependencies = {
  prismaClient: UnscopedPrismaClient;
  getRank: typeof getRankByPuuid;
};

const DEFAULT_DEPENDENCIES: DareRankCaptureDependencies = {
  prismaClient: unscopedPrisma,
  getRank: getRankByPuuid,
};

function storedRanks(ranks: Ranks) {
  return {
    soloRank: ranks.solo === undefined ? null : JSON.stringify(ranks.solo),
    flexRank: ranks.flex === undefined ? null : JSON.stringify(ranks.flex),
    ranked5sRank:
      ranks.ranked5s === undefined ? null : JSON.stringify(ranks.ranked5s),
  };
}

async function rankRequiredPuuids(
  matchData: CanonicalMatch,
  queue: "solo" | "flex",
  prismaClient: UnscopedPrismaClient,
): Promise<Set<string>> {
  const rows = await prismaClient.dare.findMany({
    where: {
      dareState: "active",
      contractJson: { not: null },
      deadlineAt: { gte: new Date(matchData.info.gameEndTimestamp) },
    },
    select: { contractJson: true },
  });
  return rankRequiredPuuidsFromContracts(
    matchData,
    queue,
    rows.flatMap((row) =>
      row.contractJson === null ? [] : [row.contractJson],
    ),
  );
}

function rankRequiredPuuidsFromContracts(
  matchData: CanonicalMatch,
  queue: "solo" | "flex",
  serializedContracts: readonly string[],
): Set<string> {
  const participants = new Set(matchData.metadata.participants);
  const required = new Set<string>();
  for (const serialized of serializedContracts) {
    const parsed = DareContractSchema.safeParse(JSON.parse(serialized));
    if (
      !parsed.success ||
      parsed.data.activation.kind !== "rank" ||
      parsed.data.activation.queue !== queue
    ) {
      continue;
    }
    for (const target of parsed.data.targets) {
      for (const account of target.accounts) {
        if (participants.has(account.puuid)) required.add(account.puuid);
      }
    }
  }
  return required;
}

function groupTrackedPlayersByPuuid(
  trackedPlayers: readonly PlayerConfigEntry[],
): Map<LeaguePuuid, { region: Region; configs: PlayerConfigEntry[] }> {
  const byPuuid = new Map<
    LeaguePuuid,
    { region: Region; configs: PlayerConfigEntry[] }
  >();
  for (const config of trackedPlayers) {
    const { puuid, region } = config.league.leagueAccount;
    const existing = byPuuid.get(puuid);
    if (existing) {
      existing.configs.push(config);
    } else {
      byPuuid.set(puuid, { region, configs: [config] });
    }
  }
  return byPuuid;
}

/**
 * Capture the post-game rank before Dare evidence is allowed to advance. A
 * Riot failure is cursor-blocking only for accounts required by an active
 * rank Dare; ordinary reports retain their existing best-effort behavior.
 */
export async function capturePostmatchRanksForDares(
  input: {
    matchData: CanonicalMatch;
    trackedPlayers: PlayerConfigEntry[];
    now?: Date | undefined;
  },
  dependencies: DareRankCaptureDependencies = DEFAULT_DEPENDENCIES,
): Promise<{
  players: Player[] | undefined;
  changes: PostmatchRankChanges | undefined;
}> {
  const queue = resolveQueueTypeFromGame(
    input.matchData.info.queueId,
    input.matchData.info.gameMode,
    input.matchData.info.gameType,
    canonicalMatchTournamentCode(input.matchData),
  );
  if (queue !== "solo" && queue !== "flex") {
    return { players: undefined, changes: undefined };
  }
  const required = await rankRequiredPuuids(
    input.matchData,
    queue,
    dependencies.prismaClient,
  );
  const matchId = input.matchData.metadata.matchId;
  const capturedAt = input.now ?? new Date();
  const changes = new Map<
    string,
    { before: Rank | undefined; after: Rank | undefined }
  >();
  const players: Player[] = [];
  for (const [puuid, { region, configs }] of groupTrackedPlayersByPuuid(
    input.trackedPlayers,
  )) {
    const lookup = await dependencies.getRank(puuid, region);
    if (lookup.status === "error") {
      if (required.has(puuid)) {
        throw new Error(
          `Rank capture required by an active Dare failed for ${puuid}.`,
        );
      }
      for (const config of configs) {
        players.push({
          config,
          ranks: { solo: undefined, flex: undefined, ranked5s: undefined },
        });
      }
      continue;
    }
    const current = rankForQueue(lookup.ranks, queue);
    const previous = await getLatestRankBefore(
      puuid,
      queue,
      input.matchData.info.gameEndTimestamp,
      dependencies.prismaClient,
    );
    await saveMatchRankHistory({
      matchId,
      puuid,
      queueType: queue,
      rankBefore: previous,
      rankAfter: current,
      matchGameCreationTimestamp: canonicalMatchCreatedAt(input.matchData),
      matchGameEndTimestamp: input.matchData.info.gameEndTimestamp,
      prismaClient: dependencies.prismaClient,
      capturedAt,
    });
    await dependencies.prismaClient.currentRankSnapshot.upsert({
      where: { puuid },
      create: { puuid, ...storedRanks(lookup.ranks), fetchedAt: capturedAt },
      update: { ...storedRanks(lookup.ranks), fetchedAt: capturedAt },
    });
    changes.set(puuid, { before: previous, after: current });
    for (const config of configs) {
      players.push({ config, ranks: lookup.ranks });
    }
  }
  return { players, changes };
}
