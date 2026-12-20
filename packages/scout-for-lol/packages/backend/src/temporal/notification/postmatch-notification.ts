import { prisma } from "#src/database/index.ts";
import { getAccountConfigsByPuuids } from "#src/database/player-accounts.ts";
import { readReportScoreboard } from "#src/evidence/report-scoreboard.ts";
import { resolvePostmatchDeliveryChannels } from "#src/league/tasks/notification-filters.ts";
import { matchLinkComponents } from "#src/league/tasks/postmatch/match-report-components.ts";
import {
  attachPreparedMatchReport,
  formatGameCompletionMessage,
  prepareMatchReport,
  type MatchReportImageModel,
} from "#src/league/tasks/postmatch/match-report-generator.ts";
import { attachReportImage } from "#src/league/tasks/postmatch/match-report-image.ts";
import { buildScoreboardReport } from "#src/league/tasks/postmatch/scoreboard-report.ts";
import { resolveScoutObservedMatchContext } from "#src/temporal/match/match-context.ts";
import type { ScoutReportComponentsSchema } from "#src/temporal/notification-lane/notification-receipts.ts";
import type {
  ScoutAttestedReportArtifact,
  ScoutAttestedUnsupportedQueueNotice,
} from "#src/temporal/notification/notification-artifact.ts";
import { buildUnsupportedQueueMessage } from "#src/league/tasks/postmatch/unsupported-queue-notice.ts";
import {
  canonicalMatchTournamentCode,
  classifyGame,
  resolveQueueTypeFromGame,
} from "@scout-for-lol/data";
import type { RiotMatchId } from "@scout-for-lol/domain/identity/brands.ts";
import { ApplicationFailure } from "@temporalio/common";
import type { MessageCreateOptions } from "discord.js";
import type { z } from "zod";

/**
 * The post-match preparation captures ranks once and freezes the report
 * inputs. Delivery attaches an image from that model without refetching ranks.
 */
export type ScoutReportComponents = z.infer<typeof ScoutReportComponentsSchema>;

export type ScoutPreparedPostmatchNotification = {
  readonly model: MatchReportImageModel;
  readonly content: string;
  readonly components: ScoutReportComponents;
};

export async function preparePostmatchNotification(
  riotMatchId: RiotMatchId,
): Promise<ScoutPreparedPostmatchNotification> {
  const scoreboard = await readReportScoreboard(riotMatchId);
  if (scoreboard !== null) {
    const players = await getAccountConfigsByPuuids(
      scoreboard.trackedPuuids,
      prisma,
    );
    const report = buildScoreboardReport(scoreboard.result, players);
    if (report === null)
      throw new Error(
        `Frozen report evidence is not renderable for ${riotMatchId}`,
      );
    return {
      model: report,
      content: formatGameCompletionMessage(
        report.players.map((player) => player.playerConfig.alias),
        report.queueType,
      ),
      components: "none",
    };
  }
  // The OBSERVED roster, which is the one the minter used to decide this
  // report was owed. Rebuilding it here asked a different question and could
  // answer it differently for reasons outside the match: the live roster is
  // narrowed by the Discord gateway's guild cache, and this Activity runs on
  // the `background` queue while the mint runs on `realtime`, so the two are
  // different worker pools. An empty rebuild produced no report at all, after
  // the cursor had already advanced past the match.
  //
  // The subscription lookup below still asks who subscribes NOW, which is
  // right — a channel that unsubscribed should not receive this. It is only
  // the PUUIDs it is keyed by that belong to the past.
  const context = await resolveScoutObservedMatchContext(riotMatchId);
  const audience = await resolvePostmatchDeliveryChannels({
    puuids: context.trackedPlayers.map(
      (player) => player.league.leagueAccount.puuid,
    ),
    queueType: resolveQueueTypeFromGame(
      context.matchData.info.queueId,
      context.matchData.info.gameMode,
      context.matchData.info.gameType,
      canonicalMatchTournamentCode(context.matchData),
    ),
  });
  const report = await prepareMatchReport(
    context.matchData,
    context.trackedPlayers,
    { targetGuildIds: audience.guildIds },
  );
  if (report === undefined || "notice" in report) {
    // The report generator found no tracked player it could render. An intent
    // exists for this match, so that is a disagreement between the producer
    // that minted it and the renderer, and no retry resolves it.
    throw ApplicationFailure.nonRetryable(
      `No image report could be prepared for ${riotMatchId} despite an intent naming it`,
      "MissingDomainRecord",
    );
  }
  return report;
}

export async function buildPreparedPostmatchNotificationMessage(
  riotMatchId: RiotMatchId,
  prepared: ScoutPreparedPostmatchNotification,
  abortSignal?: AbortSignal,
): Promise<MessageCreateOptions> {
  const message = await attachPreparedMatchReport(
    prepared,
    riotMatchId,
    undefined,
    abortSignal,
  );
  return prepared.components === "match-link"
    ? { ...message, components: matchLinkComponents(riotMatchId) }
    : message;
}

/**
 * The message a postmatch intent delivers, rebuilt from what the render
 * attested. Pure over its inputs: nothing here reads a payload, a rank, a
 * flag or a model.
 */
export function buildPostmatchNotificationMessage(
  riotMatchId: RiotMatchId,
  artifact: ScoutAttestedReportArtifact,
): MessageCreateOptions {
  const matchId = riotMatchId;
  const [attachment, embed] = attachReportImage(artifact.image, matchId);
  const files = [attachment];
  const message: MessageCreateOptions = {
    content: artifact.evidence.content,
    files,
    embeds: [embed],
  };
  switch (artifact.evidence.components) {
    case "inline-match-link":
      return message;
    case "match-link":
      return { ...message, components: matchLinkComponents(matchId) };
    case "none":
      return message;
  }
}

/** The game a post-match intent names when Scout cannot classify its queue. */
export type ScoutUnsupportedPostmatchGame = {
  readonly queueId: number;
  readonly gameMode: string;
  readonly gameType: string | null;
  readonly players: readonly string[];
};

function unsupportedGame(
  classification: Extract<ReturnType<typeof classifyGame>, { kind: "unknown" }>,
  players: readonly string[],
): ScoutUnsupportedPostmatchGame {
  if (players.length === 0) {
    // As for a report: an intent names this match, so a roster with nobody to
    // name is a disagreement between minter and renderer no retry resolves.
    throw ApplicationFailure.nonRetryable(
      "No tracked player remains to name in the unsupported-queue notice",
      "MissingDomainRecord",
    );
  }
  return {
    queueId: classification.queueId,
    gameMode: classification.gameMode,
    gameType: classification.gameType ?? null,
    players,
  };
}

/**
 * Whether this match's queue is one Scout cannot classify, and if so what the
 * notice must say. Reads the same evidence the minter classified: the frozen
 * report scoreboard when one stands, otherwise the observed payload and roster.
 */
export async function resolveUnsupportedPostmatchGame(
  riotMatchId: RiotMatchId,
): Promise<ScoutUnsupportedPostmatchGame | null> {
  const scoreboard = await readReportScoreboard(riotMatchId);
  if (scoreboard !== null) {
    const classification = classifyGame(scoreboard.result);
    if (classification.kind === "queue") return null;
    const players = await getAccountConfigsByPuuids(
      scoreboard.trackedPuuids,
      prisma,
    );
    return unsupportedGame(
      classification,
      players.map((player) => player.alias),
    );
  }
  const context = await resolveScoutObservedMatchContext(riotMatchId);
  const classification = classifyGame(context.matchData.info);
  return classification.kind === "queue"
    ? null
    : unsupportedGame(
        classification,
        context.trackedPlayers.map((player) => player.alias),
      );
}

/** The notice an unsupported-queue intent delivers; pure over the receipt. */
export function buildUnsupportedQueueNotificationMessage(
  artifact: ScoutAttestedUnsupportedQueueNotice,
): MessageCreateOptions {
  return buildUnsupportedQueueMessage({
    aliases: artifact.evidence.players,
    queueId: artifact.evidence.queueId,
    gameMode: artifact.evidence.gameMode,
  });
}
