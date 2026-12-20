import {
  getMatchPipelineState,
  type MatchPipelineState,
} from "#src/database/durable/match-pipeline-state.ts";
import { recordReceipt } from "#src/database/durable/receipt-repository.ts";
import { prisma } from "#src/database/index.ts";
import { resolvePostmatchDeliveryChannels } from "#src/league/tasks/notification-filters.ts";
import { createLogger } from "#src/logger.ts";
import { buildReceipt } from "#src/report-lake/durable-receipts.ts";
import { resolveScoutObservedMatchContext } from "#src/temporal/match/match-context.ts";
import {
  SCOUT_SILENT_POSTMATCH_RECEIPT_KIND,
  scoutNotificationRenderReceiptKind,
} from "#src/temporal/notification-lane/notification-receipts.ts";
import {
  canonicalMatchTournamentCode,
  resolveQueueTypeFromGame,
} from "@scout-for-lol/data";
import type { RiotMatchId } from "@scout-for-lol/domain/identity/brands.ts";
import { SCOUT_MATCH_RECEIPT_KINDS } from "@scout-for-lol/temporal/match-receipts";
import type { ScoutMatchRef } from "@scout-for-lol/temporal/pipeline-contracts";
import {
  ScoutSilentPostmatchBackfillResultSchema,
  type ScoutSilentBackfillSkipReason,
  type ScoutSilentPostmatchBackfillResult,
} from "@scout-for-lol/temporal/silent-postmatch-backfill";
import { ApplicationFailure } from "@temporalio/common";

const logger = createLogger("scout-v2-silent-postmatch-backfill");

/**
 * The silent post-match backfill, one match at a time.
 *
 * Records that an operator chose to leave a missed notification unsent.
 * The receipt closes the mint gap without generating an image, changing
 * rank history, creating a notification intent, or calling Discord.
 *
 * ## What it refuses, before any effect
 *
 * Everything is read from the durable pipeline state, the same aggregate the
 * per-match core resumes from, so a refusal is the fact that decided it and a
 * rerun decides it identically.
 *
 * - A match with no observation is not something this backfill can reason
 *   about; the caller named a match the pipeline never saw, and that fails
 *   non-retryably rather than being skipped quietly.
 * - A match whose silent backfill or historical render receipt stands is done.
 * - A match another pipeline owns is that pipeline's (the ownership guard):
 *   V2 repairs only what V2 processed.
 * - ARCHIVE_ONLY runs no downstream effect, and a `silent-backfill`
 *   observation mints no report intent, so neither can have a mint gap.
 * - A match whose core has not attested every phase, or whose cursors have
 *   not all advanced, is still the core's; repairing it would race the
 *   run that owns it.
 * - A match with a postmatch intent is the live lane's to render.
 * - A match with no deliverable channel would have minted no intent and
 *   needs no suppression receipt.
 */

const CORE_RECEIPT_KINDS = [
  SCOUT_MATCH_RECEIPT_KINDS.archive,
  SCOUT_MATCH_RECEIPT_KINDS.observation,
  SCOUT_MATCH_RECEIPT_KINDS.settlement,
  SCOUT_MATCH_RECEIPT_KINDS.progression,
  SCOUT_MATCH_RECEIPT_KINDS.tournament,
];

/** The first durable fact that rules this match out, or `null`. */
export function silentBackfillRefusal(
  state: MatchPipelineState,
): ScoutSilentBackfillSkipReason | null {
  const kinds = new Set(
    state.processing.receipts.map((receipt) => receipt.kind),
  );
  if (
    kinds.has(SCOUT_SILENT_POSTMATCH_RECEIPT_KIND) ||
    kinds.has(scoutNotificationRenderReceiptKind("postmatch"))
  ) {
    return "already-rendered";
  }
  if (state.processing.owner.kind !== "temporal-v2") return "not-v2-owned";
  if (state.processing.policy !== "FULL") return "archive-only";
  if (state.deliveryMode !== "live") return "observed-silent";
  const coreAttested = CORE_RECEIPT_KINDS.every((kind) => kinds.has(kind));
  const cursorsAdvanced = state.trackedAccounts.every(
    (account) => account.cursorAdvancedAt !== null,
  );
  if (!coreAttested || !cursorsAdvanced) return "core-incomplete";
  const liveIntentStands = state.intents.some(
    (record) => record.intent.kind === "postmatch",
  );
  return liveIntentStands ? "postmatch-intent-standing" : null;
}

async function requirePipelineState(
  riotMatchId: RiotMatchId,
): Promise<MatchPipelineState> {
  const state = await getMatchPipelineState(prisma, { matchId: riotMatchId });
  if (state === null) {
    throw ApplicationFailure.nonRetryable(
      `Refusing to backfill ${riotMatchId}: no observation stands for it, so the pipeline never processed it`,
      "MissingDomainRecord",
    );
  }
  return state;
}

function skipped(
  riotMatchId: RiotMatchId,
  reason: ScoutSilentBackfillSkipReason,
): ScoutSilentPostmatchBackfillResult {
  logger.info(`🤫 Silent backfill skipped ${riotMatchId}: ${reason}`);
  return ScoutSilentPostmatchBackfillResultSchema.parse({
    outcome: "skipped",
    reason,
  });
}

export async function backfillSilentPostmatchArtifact(
  input: ScoutMatchRef,
): Promise<ScoutSilentPostmatchBackfillResult> {
  const { riotMatchId } = input;
  const refusal = silentBackfillRefusal(
    await requirePipelineState(riotMatchId),
  );
  if (refusal !== null) return skipped(riotMatchId, refusal);

  // The audience the mint would have resolved: the PUUIDs the observation
  // recorded, against the subscriptions and queue filters standing now.
  const context = await resolveScoutObservedMatchContext(riotMatchId);
  const queueType = resolveQueueTypeFromGame(
    context.matchData.info.queueId,
    context.matchData.info.gameMode,
    context.matchData.info.gameType,
    canonicalMatchTournamentCode(context.matchData),
  );
  const { deliverable } = await resolvePostmatchDeliveryChannels({
    puuids: context.observedPuuids,
    queueType,
  });
  if (deliverable.length === 0) {
    return skipped(riotMatchId, "no-deliverable-channel");
  }

  const receipt = await recordReceipt(
    prisma,
    buildReceipt({
      matchId: riotMatchId,
      kind: SCOUT_SILENT_POSTMATCH_RECEIPT_KIND,
      evidence: { disposition: "leave-unsent" },
      recordedAt: new Date(),
    }),
  );
  if (receipt.outcome === "conflict") {
    throw ApplicationFailure.nonRetryable(
      `Conflicting silent post-match backfill receipt for ${riotMatchId}`,
      "DurableCommitConflict",
    );
  }
  logger.info(
    `🤫 Silent backfill ${receipt.outcome} the suppression for ${riotMatchId}`,
  );
  // Preserve the existing activity result vocabulary for retained workflows.
  return ScoutSilentPostmatchBackfillResultSchema.parse({
    outcome: receipt.outcome === "applied" ? "rendered" : "reused",
  });
}
