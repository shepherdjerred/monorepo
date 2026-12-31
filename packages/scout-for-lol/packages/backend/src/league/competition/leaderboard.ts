import type {
  CompetitionWithCriteria,
  HighestRankCriteria,
  MostRankClimbCriteria,
  PlayerId,
  Rank,
  RankedQueueType,
  Ranks,
  SnapshotType,
} from "@scout-for-lol/data/index.ts";
import {
  getCompetitionStatus,
  rankToLeaguePoints,
  RankSchema,
  rankForQueue,
  setRankForQueue,
} from "@scout-for-lol/data/index.ts";
import { assignRanks } from "#src/league/competition/leaderboard-ranking.ts";
import type {
  RankedLeaderboardEntry,
  Standings,
  UnrankedPlayers,
} from "#src/league/competition/leaderboard-types.ts";
import { sortBy } from "remeda";
import { match } from "ts-pattern";
import { z } from "zod";
import type { ExtendedPrismaClient } from "#src/database/index.ts";
import { calculateMatchLeaderboardEntries } from "#src/league/competition/leaderboard-match.ts";
import type {
  LeaderboardEntry,
  PlayerWithAccounts,
} from "#src/league/competition/processors/types.ts";
import {
  processRankCriteria,
  type RankCompetitionCriteria,
  type SnapshotData,
} from "#src/league/competition/processors/index.ts";
import {
  climbEndRanks,
  hasNoRankYet,
  startIsFromNextLadder,
  startMustBeRetaken,
} from "#src/league/competition/climb/climb-ranks.ts";
import {
  lookUpCurrentRanks,
  type CurrentRanks,
  type RankLookup,
} from "#src/league/competition/current-ranks.ts";
import {
  getSnapshot,
  getStoredSnapshot,
  hasAnyRank,
  snapshotRanks,
  snapshotRanksAt,
} from "#src/league/competition/snapshot-store.ts";
import {
  accountsOnLadder,
  highestRecordedRank,
} from "#src/league/competition/highest-rank.ts";
import { getHigherRank } from "#src/league/model/rank-history.ts";
import { createLogger } from "#src/logger.ts";

const logger = createLogger("competition-leaderboard");

function highestRankFromCurrentRanks(
  current: CurrentRanks,
  queue: RankedQueueType,
): Rank | undefined {
  let highestRank: Rank | undefined;
  for (const { ranks } of current.byAccount) {
    highestRank = getHigherRank(highestRank, rankForQueue(ranks, queue));
  }
  return highestRank;
}

// ============================================================================
// Snapshot Data Fetching
// ============================================================================

type RankStandingsInput = {
  prisma: ExtendedPrismaClient;
  competition: CompetitionWithCriteria;
  players: PlayerWithAccounts[];
  status: ReturnType<typeof getCompetitionStatus>;
  lookUp: RankLookup;
};

/** What a rank competition is scored on. */
type RankData = {
  snapshots: SnapshotData;
  /** Players who may well have a rank, but Riot did not give it just now. */
  unanswered: ReadonlySet<PlayerId>;
};

/**
 * A rank competition's entries, and the players who have no rank to score. One
 * Riot did not answer for is in neither: they are not without a rank.
 */
function rankStandings(
  criteria: RankCompetitionCriteria,
  players: PlayerWithAccounts[],
  { snapshots, unanswered }: RankData,
): { entries: LeaderboardEntry[]; unrecorded: UnrankedPlayers } {
  const entries = processRankCriteria(criteria, players, snapshots);
  const scored = new Set(entries.map(({ playerId }) => playerId));
  const unrecorded = players
    .filter(
      ({ id, participantStatus }) =>
        !scored.has(id) && !unanswered.has(id) && participantStatus !== "LEFT",
    )
    .map(({ id, alias }) => ({ playerId: id, playerName: alias }));
  return { entries, unrecorded };
}

/**
 * Each player's starting and closing ranks for a climb. A finished climb reads
 * both from its snapshots; until then the closing rank is Riot's answer now,
 * unless a rank reset has already stopped that player.
 */
async function climbSnapshots(
  input: RankStandingsInput & { criteria: MostRankClimbCriteria },
): Promise<RankData> {
  const { prisma, competition, criteria, players, status, lookUp } = input;
  const { startDate, endDate } = competition;
  if (startDate === null || endDate === null) {
    throw new Error(
      `Competition ${competition.id.toString()} has no resolved dates`,
    );
  }
  const startSnapshots: SnapshotData["startSnapshots"] = {};
  const endSnapshots: SnapshotData["endSnapshots"] = {};
  const unanswered = new Set<PlayerId>();
  const climb = { startDate };
  const withoutStart = async (player: PlayerWithAccounts) => {
    if (status === "ENDED") return;
    const known = await hasNoRankYet({
      climb,
      player,
      queues: criteria.queues,
      now: new Date(),
      lookUp,
    });
    if (!known) unanswered.add(player.id);
  };
  await Promise.all(
    players.map(async (player) => {
      const snapshot = async (snapshotType: SnapshotType) =>
        await getStoredSnapshot(prisma, {
          competitionId: competition.id,
          playerId: player.id,
          snapshotType,
          criteria,
        });
      // Unranked players have no starting rank until they are placed, so they
      // are left out until then.
      const started = await snapshot("START");
      if (
        started === null ||
        startMustBeRetaken(climb, player, started.takenAt)
      ) {
        await withoutStart(player);
        return;
      }
      const start = snapshotRanksAt(started);
      if (start === undefined || startIsFromNextLadder(climb, player, start)) {
        await withoutStart(player);
        return;
      }
      startSnapshots[player.id] = start;
      if (status !== "ENDED") {
        // Someone with a starting rank has one now too, whatever Riot answers.
        unanswered.add(player.id);
        const end = await climbEndRanks({
          prisma,
          criteria,
          player,
          start,
          endDate,
          now: new Date(),
          lookUp,
        });
        if (end !== undefined) endSnapshots[player.id] = end;
        return;
      }
      const ended = await snapshot("END");
      if (ended === null) {
        throw new Error(
          `Missing END snapshot for player ${player.id.toString()} in competition ${competition.id.toString()}. ` +
            `Cannot calculate final rank climb without end data. Use debug command to create snapshots.`,
        );
      }
      const end = snapshotRanksAt(ended);
      if (end !== undefined) endSnapshots[player.id] = end;
    }),
  );
  return {
    snapshots: { startSnapshots, endSnapshots, currentRanks: {} },
    unanswered,
  };
}

/** Riot's answer now for the accounts a competition already counts. */
async function ranksOnLadder(
  lookUp: RankLookup,
  startDate: Date | null,
  { id, accounts }: PlayerWithAccounts,
): Promise<CurrentRanks | undefined> {
  if (startDate === null) return undefined;
  return await lookUp({
    id,
    accounts: accountsOnLadder(startDate, accounts, new Date()),
  });
}

/**
 * Each player's highest rank while the competition ran: from their recorded
 * games, and from Riot's answer now while it is still running. A finished one
 * falls back to the rank stored at its end for a player with no games.
 */
async function highestRankSnapshots(
  input: RankStandingsInput & { criteria: HighestRankCriteria },
): Promise<RankData> {
  const { prisma, competition, criteria, players, status, lookUp } = input;
  const currentRanks: SnapshotData["currentRanks"] = {};
  const unanswered = new Set<PlayerId>();
  await Promise.all(
    players.map(async (player) => {
      const { startDate } = competition;
      const endDate = status === "ACTIVE" ? new Date() : competition.endDate;
      const current =
        status === "ACTIVE"
          ? await ranksOnLadder(lookUp, startDate, player)
          : undefined;
      const endSnapshot =
        status === "ENDED"
          ? await getSnapshot(prisma, {
              competitionId: competition.id,
              playerId: player.id,
              snapshotType: "END",
              criteria,
            })
          : undefined;
      const selected: Ranks = {};
      for (const queueType of criteria.queues) {
        let highest =
          startDate === null || endDate === null
            ? undefined
            : await highestRecordedRank(
                prisma,
                {
                  competitionId: competition.id,
                  criteria,
                  player,
                  window: { startDate, endDate },
                },
                queueType,
              );
        if (current !== undefined) {
          highest = getHigherRank(
            highest,
            highestRankFromCurrentRanks(current, queueType),
          );
        }
        const endRanks = snapshotRanks(endSnapshot);
        if (highest === undefined && endRanks !== undefined) {
          highest = rankForQueue(endRanks, queueType);
        }
        if (highest !== undefined) {
          setRankForQueue(selected, queueType, highest);
        }
      }
      if (hasAnyRank(selected)) currentRanks[player.id] = selected;
      else if (current?.complete === false) unanswered.add(player.id);
    }),
  );
  return {
    snapshots: { startSnapshots: {}, endSnapshots: {}, currentRanks },
    unanswered,
  };
}

// ============================================================================
// Main Leaderboard Calculation
// ============================================================================

/** The ranked entries of {@link calculateStandings}, without the others. */
export async function calculateLeaderboard(
  prisma: ExtendedPrismaClient,
  competition: CompetitionWithCriteria,
  lookUp?: RankLookup,
): Promise<RankedLeaderboardEntry[]> {
  const { entries } = await calculateStandings(prisma, competition, lookUp);
  return entries;
}

/**
 * Calculate the standings of a competition
 *
 * Orchestrates the entire pipeline:
 * 1. Validate competition status
 * 2. Get participants
 * 3. Evaluate match-based criteria via DuckDB report lake or rank-based criteria via snapshots/rank history
 * 4. Attach participant status metadata
 * 5. Sort and assign ranks
 *
 * @param prisma Prisma client instance
 * @param competition Competition with parsed criteria
 * @param lookUp How to ask Riot where a player stands now
 * @returns Sorted and ranked entries, and the players with no rank to score
 * @throws Error if competition is in DRAFT status
 */
export async function calculateStandings(
  prisma: ExtendedPrismaClient,
  competition: CompetitionWithCriteria,
  lookUp: RankLookup = lookUpCurrentRanks,
): Promise<Standings> {
  const status = getCompetitionStatus(competition);

  logger.info(
    `[Leaderboard] Calculating leaderboard for competition ${competition.id.toString()} (${status})`,
  );

  // DRAFT competitions don't have a leaderboard yet
  if (status === "DRAFT") {
    throw new Error("Cannot calculate leaderboard for DRAFT competition");
  }

  // Include every player who ever joined. Players who leave mid-competition
  // remain scored for the full competition window; invited-never-joined users
  // are excluded because joinedAt stays null.
  const participants = await prisma.competitionParticipant.findMany({
    where: {
      competitionId: competition.id,
      joinedAt: { not: null },
    },
    include: {
      player: {
        include: {
          accounts: true,
        },
      },
    },
  });

  if (participants.length === 0) {
    logger.info("[Leaderboard] No participants found");
    return { entries: [], unrecorded: [] };
  }

  // Map to PlayerWithAccounts type
  const players: PlayerWithAccounts[] = participants.map((participant) => ({
    id: participant.player.id,
    alias: participant.player.alias,
    discordId: participant.player.discordId,
    participantStatus: participant.status,
    leftAt: participant.leftAt,
    accounts: participant.player.accounts.map((account) => ({
      id: account.id,
      alias: account.alias,
      puuid: account.puuid,
      region: account.region,
    })),
  }));

  logger.info(`[Leaderboard] Found ${players.length.toString()} participants`);

  const standings = { prisma, competition, players, status, lookUp };
  const { entries, unrecorded } = await match(competition.criteria)
    .with({ type: "HIGHEST_RANK" }, async (criteria) =>
      rankStandings(
        criteria,
        players,
        await highestRankSnapshots({ ...standings, criteria }),
      ),
    )
    .with({ type: "MOST_RANK_CLIMB" }, async (criteria) =>
      rankStandings(
        criteria,
        players,
        await climbSnapshots({ ...standings, criteria }),
      ),
    )
    .with(
      { type: "MOST_GAMES_PLAYED" },
      { type: "MOST_WINS_PLAYER" },
      { type: "MOST_WINS_CHAMPION" },
      { type: "HIGHEST_WIN_RATE" },
      async (matchCriteria) => ({
        entries: await calculateMatchLeaderboardEntries(
          prisma,
          competition,
          matchCriteria,
          players,
        ),
        unrecorded: [],
      }),
    )
    .exhaustive();

  const participantMetadata = new Map(
    players.map((player) => [
      player.id,
      { status: player.participantStatus, leftAt: player.leftAt },
    ]),
  );
  const entriesWithParticipantMetadata: LeaderboardEntry[] = entries.map(
    (entry) => {
      const metadata = participantMetadata.get(entry.playerId);
      if (metadata === undefined) {
        return entry;
      }
      return {
        ...entry,
        metadata: {
          ...entry.metadata,
          participantStatus: metadata.status,
          ...(metadata.leftAt === null || metadata.leftAt === undefined
            ? {}
            : { participantLeftAt: metadata.leftAt.toISOString() }),
        },
      };
    },
  );

  logger.info(
    `[Leaderboard] Processed ${entriesWithParticipantMetadata.length.toString()} leaderboard entries`,
  );

  // Sort entries by score
  const sorted = sortBy(entriesWithParticipantMetadata, [
    (entry) => {
      // Use a comparator that works for both numbers and Ranks
      // We'll sort by converting to a sortable value
      const numResult = z.number().safeParse(entry.score);
      if (numResult.success) {
        return numResult.data;
      }
      // For Rank, validate and use league points as the sort key
      const rankResult = RankSchema.safeParse(entry.score);
      // Fallback to 0 for invalid data
      return rankResult.success ? rankToLeaguePoints(rankResult.data) : 0;
    },
    "desc", // Higher is better
  ]);

  // Assign ranks with tie handling
  const ranked = assignRanks(sorted);

  logger.info(
    `[Leaderboard] ✅ Leaderboard calculated with ${ranked.length.toString()} entries`,
  );

  return { entries: ranked, unrecorded };
}
