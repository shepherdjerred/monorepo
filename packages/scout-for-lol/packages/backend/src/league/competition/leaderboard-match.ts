import {
  PlayerIdSchema,
  type CompetitionWithCriteria,
  type HighestWinRateCriteria,
  type MostGamesPlayedCriteria,
  type MostWinsChampionCriteria,
  type MostWinsPlayerCriteria,
  type PlayerId,
} from "@scout-for-lol/data";
import { compileScoutQl } from "@scout-for-lol/data/model/scoutql/parse/compile.ts";
import { match } from "ts-pattern";
import type { ExtendedPrismaClient } from "#src/database/index.ts";
import { competitionCriterionQuery } from "#src/league/competition/analysis-queries.ts";
import type {
  LeaderboardEntry,
  PlayerWithAccounts,
} from "#src/league/competition/processors/types.ts";
import { createLogger } from "#src/logger.ts";
import { guildScope } from "#src/reports/duckdb/scope.ts";
import { executeCompiledReportQuery } from "#src/reports/query/query-engine.ts";
import type {
  ReportQueryResult,
  ReportResultRow,
} from "#src/reports/query/query-types.ts";

const logger = createLogger("competition-leaderboard-match");

export type MatchCompetitionCriteria =
  | MostGamesPlayedCriteria
  | MostWinsPlayerCriteria
  | MostWinsChampionCriteria
  | HighestWinRateCriteria;

export type MatchPlayerStats = {
  games: number;
  wins: number;
  winRate: number | null;
};

function numericOutput(row: ReportResultRow, column: string): number {
  const value = row.values.find((entry) => entry.column === column)?.value;
  if (typeof value !== "number") {
    throw new TypeError(
      `Competition leaderboard row "${row.label}" is missing numeric column "${column}".`,
    );
  }
  return value;
}

export function statsByPlayerIdFromResult(
  criteria: MatchCompetitionCriteria,
  result: Pick<ReportQueryResult, "rows">,
): Map<PlayerId, MatchPlayerStats> {
  const statsByPlayerId = new Map<PlayerId, MatchPlayerStats>();
  for (const row of result.rows) {
    if (
      row.mentionIdentity?.kind !== "player" ||
      row.mentionIdentity.playerId === null
    ) {
      throw new TypeError(
        `Competition leaderboard row "${row.label}" is missing its player identity.`,
      );
    }
    const playerId = PlayerIdSchema.parse(row.mentionIdentity.playerId);
    const stats = match(criteria)
      .with({ type: "MOST_GAMES_PLAYED" }, (): MatchPlayerStats => ({
        games: numericOutput(row, "games"),
        wins: 0,
        winRate: null,
      }))
      .with(
        { type: "MOST_WINS_PLAYER" },
        { type: "MOST_WINS_CHAMPION" },
        (): MatchPlayerStats => ({
          games: numericOutput(row, "games"),
          wins: numericOutput(row, "wins"),
          winRate: null,
        }),
      )
      .with({ type: "HIGHEST_WIN_RATE" }, (): MatchPlayerStats => ({
        games: numericOutput(row, "games"),
        wins: numericOutput(row, "wins"),
        winRate: numericOutput(row, "win_rate"),
      }))
      .exhaustive();
    statsByPlayerId.set(playerId, stats);
  }
  return statsByPlayerId;
}

export function buildMatchLeaderboardEntries(
  criteria: MatchCompetitionCriteria,
  players: PlayerWithAccounts[],
  statsByPlayerId: ReadonlyMap<PlayerId, MatchPlayerStats>,
): LeaderboardEntry[] {
  return match(criteria)
    .with({ type: "MOST_GAMES_PLAYED" }, () =>
      players.map((player) => ({
        playerId: player.id,
        playerName: player.alias,
        score: statsByPlayerId.get(player.id)?.games ?? 0,
        discordId: player.discordId,
      })),
    )
    .with({ type: "MOST_WINS_PLAYER" }, () =>
      players.map((player) => {
        const stats = statsByPlayerId.get(player.id);
        const wins = stats?.wins ?? 0;
        const games = stats?.games ?? 0;
        return {
          playerId: player.id,
          playerName: player.alias,
          score: wins,
          metadata: {
            wins,
            games,
            losses: games - wins,
          },
          discordId: player.discordId,
        };
      }),
    )
    .with({ type: "MOST_WINS_CHAMPION" }, (championCriteria) =>
      players.map((player) => {
        const stats = statsByPlayerId.get(player.id);
        const wins = stats?.wins ?? 0;
        const games = stats?.games ?? 0;
        return {
          playerId: player.id,
          playerName: player.alias,
          score: wins,
          metadata: {
            championId: championCriteria.championId,
            wins,
            games,
            losses: games - wins,
          },
          discordId: player.discordId,
        };
      }),
    )
    .with({ type: "HIGHEST_WIN_RATE" }, (winRateCriteria) => {
      const entries: LeaderboardEntry[] = [];
      for (const player of players) {
        const stats = statsByPlayerId.get(player.id);
        if (stats === undefined || stats.games < winRateCriteria.minGames) {
          continue;
        }
        const winRate =
          stats.winRate ?? (stats.games > 0 ? stats.wins / stats.games : 0);
        entries.push({
          playerId: player.id,
          playerName: player.alias,
          score: winRate,
          metadata: {
            wins: stats.wins,
            games: stats.games,
            losses: stats.games - stats.wins,
            winRate,
          },
          discordId: player.discordId,
        });
      }
      return entries;
    })
    .exhaustive();
}

export async function calculateMatchLeaderboardEntries(
  prisma: ExtendedPrismaClient,
  competition: CompetitionWithCriteria,
  criteria: MatchCompetitionCriteria,
  players: PlayerWithAccounts[],
): Promise<LeaderboardEntry[]> {
  const now = new Date();
  const startDate = competition.startDate;
  const endDate =
    competition.endDate !== null && competition.endDate < now
      ? competition.endDate
      : now;

  let statsByPlayerId = new Map<PlayerId, MatchPlayerStats>();
  if (startDate !== null && startDate <= endDate) {
    const rowLimit = Math.max(100, players.length);
    const queryText = competitionCriterionQuery(
      criteria,
      competition.id,
      competition.gameVariant,
      rowLimit,
    );
    const result = await executeCompiledReportQuery(
      {
        prisma,
        scope: guildScope(competition.serverId),
        sourceCompetitionId: competition.id,
        now,
        rangeOverride: { startDate, endDate },
        rowLimitCeiling: rowLimit,
      },
      compileScoutQl(queryText),
    );
    logger.info(
      `[Leaderboard] Evaluated ${criteria.type} via report lake (${result.rowsScanned.toString()} rows scanned, ${result.rows.length.toString()} player rows)`,
    );
    statsByPlayerId = statsByPlayerIdFromResult(criteria, result);
  }

  return buildMatchLeaderboardEntries(criteria, players, statsByPlayerId);
}
