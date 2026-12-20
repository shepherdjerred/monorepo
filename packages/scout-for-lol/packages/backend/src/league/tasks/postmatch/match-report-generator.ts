import type { PostmatchRankChanges } from "#src/dares/lifecycle/dare-rank-capture.ts";
import { toArenaMatch, toMatch } from "#src/league/model/match.ts";
import { getPlayer } from "#src/league/model/player.ts";
import {
  getLatestRankBefore,
  saveMatchRankHistory,
} from "#src/league/model/rank-history.ts";
import { createLogger } from "#src/logger.ts";
import {
  classicAssetResolutionFailuresTotal,
  reportsFailedTotal,
  reportsGeneratedTotal,
  scoutItemCacheMissTotal,
  unsupportedQueueReportsTotal,
} from "#src/metrics/index.ts";
import {
  type DiscordGuildId,
  isArenaQueueOrMode,
  isClassicAssetMode,
  isClassicQueueType,
  type Player,
  type PlayerConfigEntry,
  type QueueType,
  queueTypeToDisplayString,
  type Rank,
  rankForQueue,
  classifyGame,
  canonicalMatchCreatedAt,
  type CanonicalMatch,
  resolveQueueTypeFromGame,
  type GameClassification,
  type ArenaMatch,
  type ClassicMatch,
  type CompletedMatch,
  type RiotMatchId,
  canonicalMatchTournamentCode,
} from "@scout-for-lol/data/index.ts";
import { setItemMissHandler } from "@scout-for-lol/report";
import type { MessageCreateOptions } from "discord.js";
import { z } from "zod";
import { buildClassicMatch } from "./match-report-classic.ts";
import { inlineMatchLink } from "./match-report-components.ts";
import { logErrorDetails } from "./match-report-debug.ts";
import { createMatchImage } from "./match-report-image.ts";
import { buildUnsupportedQueueMessage } from "./unsupported-queue-notice.ts";

const logger = createLogger("postmatch-match-report-generator");

// Wire the report package's item-cache miss callback so we can log + meter
// the event. Fires whenever satori renders the "?" placeholder because
// the requested item id isn't in the bundled Data Dragon snapshot — i.e.
// Riot shipped a new item between updates. Single-install at module init.
setItemMissHandler(({ itemId }) => {
  logger.warn(
    `[image-cache] ⚠️  Item ${itemId.toString()} not in cache — rendered placeholder. Refresh Data Dragon if sustained.`,
  );
  scoutItemCacheMissTotal.inc({ item_id: itemId.toString() });
});

/** Format a natural language message about who finished the game */
export function formatGameCompletionMessage(
  playerAliases: string[],
  queueType: QueueType,
): string {
  const queueName = queueTypeToDisplayString(queueType);
  const validAliases = z
    .array(z.string().min(1))
    .parse(playerAliases.filter((alias) => alias.trim().length > 0));

  if (validAliases.length === 0) {
    return `Game finished: ${queueName}`;
  }

  if (validAliases.length === 1) {
    const soloAlias = z.string().parse(validAliases[0]);
    const article = queueName === "arena" ? "an" : "a";
    return `${soloAlias} finished ${article} ${queueName} game`;
  }

  if (validAliases.length === 2) {
    const firstAlias = z.string().parse(validAliases[0]);
    const secondAlias = z.string().parse(validAliases[1]);
    const article = queueName === "arena" ? "an" : "a";
    return `${firstAlias} and ${secondAlias} finished ${article} ${queueName} game`;
  }

  const allButLast = validAliases.slice(0, -1).join(", ");
  const lastAlias = z.string().parse(validAliases.at(-1));
  const article = queueName === "arena" ? "an" : "a";
  return `${allButLast}, and ${lastAlias} finished ${article} ${queueName} game`;
}

export type MatchReportImageModel = ArenaMatch | ClassicMatch | CompletedMatch;

export type PreparedMatchReportImage = {
  readonly model: MatchReportImageModel;
  readonly content: string;
  readonly components: "inline-match-link" | "none";
};

type PreparedMatchReportNotice = {
  readonly notice: MessageCreateOptions;
};

function prepareClassicMatch(
  matchData: CanonicalMatch,
  matchId: RiotMatchId,
  playersInMatch: PlayerConfigEntry[],
): PreparedMatchReportImage | undefined {
  logger.info(`[generateMatchReport] 🕰️ Processing as League Classic match`);
  const classicMatch = buildClassicMatch(matchData, playersInMatch);
  if (classicMatch === undefined) {
    logger.warn(
      `[generateMatchReport] All tracked players filtered out due to participant mismatch in Classic match ${matchId}`,
    );
    return undefined;
  }
  return {
    model: classicMatch,
    content: `${formatGameCompletionMessage(
      classicMatch.players.map((player) => player.playerConfig.alias),
      classicMatch.queueType,
    )}\n\n${inlineMatchLink(matchId)}`,
    components: "inline-match-link",
  };
}

/**
 * Process arena match and generate Discord message
 */
type ArenaMatchContext = {
  players: Awaited<ReturnType<typeof getPlayer>>[];
  matchData: CanonicalMatch;
  matchId: RiotMatchId;
  playersInMatch: PlayerConfigEntry[];
};

function prepareArenaMatch(
  ctx: ArenaMatchContext,
): PreparedMatchReportImage | undefined {
  const { players, matchData, matchId, playersInMatch } = ctx;
  logger.info(`[generateMatchReport] 🎯 Processing as arena match`);
  const arenaMatch = toArenaMatch(players, matchData);

  if (arenaMatch === undefined) {
    logger.warn(
      `[generateMatchReport] All tracked players filtered out due to participant mismatch in arena match ${matchId}`,
    );
    return undefined;
  }

  // Generate completion message
  const playerAliases = playersInMatch.map((p) => p.alias);
  const completionMessage = formatGameCompletionMessage(
    playerAliases,
    arenaMatch.queueType,
  );

  // No "View match" link: the Explore match page rejects Arena matches
  // (isExploreMatchSnapshotSupported), so a link here would open
  // "Match unavailable".
  return {
    model: arenaMatch,
    content: completionMessage,
    components: "none",
  };
}

type StandardMatchContext = {
  players: Awaited<ReturnType<typeof getPlayer>>[];
  matchData: CanonicalMatch;
  matchId: RiotMatchId;
  playersInMatch: PlayerConfigEntry[];
  prefetchedRankChanges?: PostmatchRankChanges | undefined;
};

/**
 * A finished game whose queue Scout cannot name. Users hear that it was seen
 * and not reported, rather than receiving a report labelled as another mode.
 */
function unsupportedQueueMessage(
  matchId: RiotMatchId,
  playersInMatch: readonly { alias: string }[],
  classification: Extract<GameClassification, { kind: "unknown" }>,
): MessageCreateOptions {
  unsupportedQueueReportsTotal.inc();
  logger.warn(
    `[generateMatchReport] Unsupported queue for ${matchId}: queueId=${classification.queueId.toString()} gameMode=${classification.gameMode} gameType=${classification.gameType ?? "unknown"}`,
  );
  return buildUnsupportedQueueMessage({
    aliases: playersInMatch.map((player) => player.alias),
    queueId: classification.queueId,
    gameMode: classification.gameMode,
  });
}

/**
 * Process standard match and generate Discord message
 */
async function prepareStandardMatch(
  ctx: StandardMatchContext,
): Promise<PreparedMatchReportImage | PreparedMatchReportNotice | undefined> {
  const { players, matchData, matchId, playersInMatch, prefetchedRankChanges } =
    ctx;
  logger.info(`[generateMatchReport] ⚔️  Processing as standard match`);
  // Process match for all tracked players
  if (players.length === 0) {
    throw new Error("No player data available");
  }

  const classification = classifyGame({
    queueId: matchData.info.queueId,
    gameMode: matchData.info.gameMode,
    gameType: matchData.info.gameType,
    tournamentCode: canonicalMatchTournamentCode(matchData),
  });
  if (classification.kind === "unknown") {
    return {
      notice: unsupportedQueueMessage(matchId, playersInMatch, classification),
    };
  }
  const queueType = classification.queue;
  const queue =
    queueType === "solo" || queueType === "flex" || queueType === "ranked 5s"
      ? queueType
      : undefined;

  // Build rank map for each player by looking up previous rank and using current as "after"
  const playerRanksMap = new Map<
    string,
    { before: Rank | undefined; after: Rank | undefined }
  >(prefetchedRankChanges);

  if (queue && prefetchedRankChanges === undefined) {
    await Promise.all(
      players.map(async (player) => {
        const puuid = player.config.league.leagueAccount.puuid;
        const currentRank = rankForQueue(player.ranks, queue); // This is POST-match rank (already fetched by getPlayer)

        // Look up the most recent rank before this match
        const previousRank = await getLatestRankBefore(
          puuid,
          queue,
          matchData.info.gameEndTimestamp,
        );

        // Store this match's rank history
        await saveMatchRankHistory({
          matchId,
          puuid,
          queueType: queue,
          rankBefore: previousRank,
          rankAfter: currentRank,
          matchGameCreationTimestamp: canonicalMatchCreatedAt(matchData),
          matchGameEndTimestamp: matchData.info.gameEndTimestamp,
        });

        playerRanksMap.set(puuid, {
          before: previousRank,
          after: currentRank,
        });
      }),
    );
  }

  // Build CompletedMatch with per-player rank data
  const completedMatch = toMatch(players, matchData, playerRanksMap);

  if (completedMatch === undefined) {
    logger.warn(
      `[generateMatchReport] All tracked players filtered out due to participant mismatch in match ${matchId}`,
    );
    return undefined;
  }

  // Generate completion message
  const playerAliases = playersInMatch.map((p) => p.alias);
  const queueTypeForMessage = queueType;
  const completionMessage = formatGameCompletionMessage(
    playerAliases,
    queueTypeForMessage,
  );

  return {
    model: completedMatch,
    content: `${completionMessage}\n\n${inlineMatchLink(matchId)}`,
    components: "inline-match-link",
  };
}

/**
 * Options for generating a match report
 */
export type GenerateMatchReportOptions = {
  /** Guild IDs that will receive this report - used for feature flag checks */
  targetGuildIds: DiscordGuildId[];
  /** Player/rank data captured before Dare settlement. */
  prefetchedPlayers?: Player[] | undefined;
  prefetchedRankChanges?: PostmatchRankChanges | undefined;
  /** An already-rendered, verified report image; see `createMatchImage`. */
  prerenderedImage?: Uint8Array | undefined;
};

export type GenerateMatchReportDependencies = {
  prepareClassicMatch: typeof prepareClassicMatch;
  getPlayer: typeof getPlayer;
  prepareArenaMatch: typeof prepareArenaMatch;
  prepareStandardMatch: typeof prepareStandardMatch;
};

const defaultGenerateMatchReportDependencies: GenerateMatchReportDependencies =
  {
    prepareClassicMatch,
    getPlayer,
    prepareArenaMatch,
    prepareStandardMatch,
  };

/**
 * Prepare the render model and message furniture for a Discord match report.
 *
 * @param matchData - The match data from Riot API
 * @param trackedPlayers - List of player configs to include in the match (should be in the match)
 * @param options - Options including target guild IDs for feature flag checks
 * @returns Prepared report model, a text-only notice, or undefined if no tracked players were found
 */
export async function prepareMatchReport(
  matchData: CanonicalMatch,
  trackedPlayers: PlayerConfigEntry[],
  options: GenerateMatchReportOptions,
  dependencies: GenerateMatchReportDependencies = defaultGenerateMatchReportDependencies,
): Promise<PreparedMatchReportImage | PreparedMatchReportNotice | undefined> {
  const matchId = matchData.metadata.matchId;
  logger.info(
    `[generateMatchReport] 🎮 Generating report for match ${matchId}`,
  );

  try {
    // Determine which tracked players are in this match
    const playersInMatch = trackedPlayers.filter((player) =>
      matchData.metadata.participants.includes(
        player.league.leagueAccount.puuid,
      ),
    );

    // Note: the authoritative match JSON is written to S3 upstream by the
    // polling ingest gate (recordMatchForReportStore in
    // match-history-polling.ts) before this runs, so there is no S3 match
    // write here.

    if (playersInMatch.length === 0) {
      logger.info(
        `[generateMatchReport] ⚠️  No tracked players found in match ${matchId}`,
      );
      return undefined;
    }

    logger.info(
      `[generateMatchReport] 👥 Found ${playersInMatch.length.toString()} tracked player(s) in match: ${playersInMatch.map((p) => p.alias).join(", ")}`,
    );

    const queueType = resolveQueueTypeFromGame(
      matchData.info.queueId,
      matchData.info.gameMode,
      matchData.info.gameType,
      canonicalMatchTournamentCode(matchData),
    );
    if (
      isClassicQueueType(queueType) &&
      isClassicAssetMode(matchData.info.queueId, matchData.info.gameMode)
    ) {
      return dependencies.prepareClassicMatch(
        matchData,
        matchId,
        playersInMatch,
      );
    }

    // Get full player data with ranks
    const players =
      options.prefetchedPlayers ??
      (await Promise.all(
        playersInMatch.map((playerConfig) =>
          dependencies.getPlayer(playerConfig),
        ),
      ));

    // Process match based on queue type
    return isArenaQueueOrMode(matchData.info.queueId, matchData.info.gameMode)
      ? dependencies.prepareArenaMatch({
          players,
          matchData,
          matchId,
          playersInMatch,
        })
      : await dependencies.prepareStandardMatch({
          players,
          matchData,
          matchId,
          playersInMatch,
          ...(options.prefetchedRankChanges === undefined
            ? {}
            : { prefetchedRankChanges: options.prefetchedRankChanges }),
        });
  } catch (error) {
    const queueType =
      resolveQueueTypeFromGame(
        matchData.info.queueId,
        matchData.info.gameMode,
        matchData.info.gameType,
        canonicalMatchTournamentCode(matchData),
      ) ?? "unknown";
    reportsFailedTotal.inc({ queue_type: queueType });
    logErrorDetails(error, matchId, matchData, trackedPlayers);
    throw error;
  }
}

/** Turn a prepared report into an in-memory Discord attachment. */
export async function attachPreparedMatchReport(
  prepared: Pick<PreparedMatchReportImage, "model" | "content">,
  matchId: RiotMatchId,
  prerenderedImage?: Uint8Array,
  abortSignal?: AbortSignal,
): Promise<MessageCreateOptions> {
  const { model, content } = prepared;
  const queueType = model.queueType ?? "unknown";
  try {
    const [attachment, embed] = await createMatchImage(
      model,
      matchId,
      prerenderedImage,
      abortSignal,
    );
    reportsGeneratedTotal.inc({ queue_type: queueType });
    return { content, files: [attachment], embeds: [embed] };
  } catch (error) {
    if ("mapName" in model) {
      classicAssetResolutionFailuresTotal.inc({
        phase: "postmatch",
        reason: "asset",
      });
      logger.error("Classic postmatch report asset rendering failed", error, {
        championIds: [...model.teams.blue, ...model.teams.red].map(
          (champion) => champion.championId,
        ),
        matchId,
      });
    }
    reportsFailedTotal.inc({ queue_type: queueType });
    throw error;
  }
}

/** Build a report for callers that prepare and attach in the same process. */
export async function generateMatchReport(
  matchData: CanonicalMatch,
  trackedPlayers: PlayerConfigEntry[],
  options: GenerateMatchReportOptions,
  dependencies: GenerateMatchReportDependencies = defaultGenerateMatchReportDependencies,
): Promise<MessageCreateOptions | undefined> {
  const prepared = await prepareMatchReport(
    matchData,
    trackedPlayers,
    options,
    dependencies,
  );
  if (prepared === undefined) return undefined;
  if ("notice" in prepared) return prepared.notice;
  return await attachPreparedMatchReport(
    prepared,
    matchData.metadata.matchId,
    options.prerenderedImage,
  );
}
