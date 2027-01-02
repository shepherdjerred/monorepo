import type {
  InteractiveOutcome,
  ScoutBackgroundJobInput,
  ScoutChampionMasteryRefreshInput,
  ScoutIngestionReconciliationInput,
  ScoutInitialHistoryInput,
  ScoutExploreTimelineInput,
  ScoutExploreTimelineResult,
  ScoutInteractiveRunInput,
  ScoutQueueCanaryInput,
  ScoutQueueCanaryProbeResult,
  ScoutReportLakeInput,
  ScoutReportRunInput,
  ScoutReportScheduleReconcilerInput,
  ScoutWorkflowStatus,
  ScoutHallBaselineInput,
  ScoutChallengeRunRecomputeInput,
  ScoutDuelSeriesInput,
  ScoutCoachReviewInput,
  ScoutCoachReviewResult,
  ScoutCrawlFrontierPruneInput,
  ScoutCrawlFrontierPruneResult,
  ScoutParticipantCrawlInput,
  ScoutParticipantCrawlResult,
} from "#src/contracts.ts";
import type {
  ScoutExploreHistoryInput,
  ScoutExploreHistoryResult,
} from "#src/explore-history.ts";
import type {
  ScoutLakeProjectionInputEnvelope,
  ScoutLakeProjectionResultEnvelope,
  ScoutClientMatchDispatchInputEnvelope,
  ScoutMatchProcessingInputEnvelope,
  ScoutMatchProcessingResultEnvelope,
  ScoutNotificationInputEnvelope,
  ScoutNotificationResultEnvelope,
  ScoutPipelineReconciliationInputEnvelope,
  ScoutPipelineReconciliationResultEnvelope,
  ScoutPostMatchDiscoveryInputEnvelope,
  ScoutPostMatchDiscoveryResultEnvelope,
  ScoutPrematchDiscoveryInputEnvelope,
  ScoutPrematchDiscoveryResultEnvelope,
  ScoutPrematchGameInputEnvelope,
  ScoutPrematchGameResultEnvelope,
  ScoutRecoveryBatchInputEnvelope,
  ScoutRecoveryBatchResultEnvelope,
} from "#src/workflow-contracts.ts";
import type {
  ScoutSilentPostmatchBackfillInputEnvelope,
  ScoutSilentPostmatchBackfillResultEnvelope,
} from "#src/silent-postmatch-backfill.ts";
import {
  scoutBackgroundJobWorkflow as backgroundJob,
  scoutChampionMasteryRefreshWorkflow as championMasteryRefresh,
  scoutExploreHistoryWorkflow as exploreHistory,
  scoutExploreTimelineWorkflow as exploreTimeline,
  scoutIngestionReconciliationWorkflow as ingestionReconciliation,
  scoutInitialHistoryWorkflow as initialHistory,
} from "./background.ts";
import {
  scoutReportLakeWorkflow as reportLake,
  scoutReportRunWorkflow as reportRun,
  scoutReportScheduleReconcilerWorkflow as reportScheduleReconciler,
} from "./reports.ts";
import { scoutInteractiveRunWorkflow as interactiveRun } from "./interactive.ts";
import { scoutQueueCanaryWorkflow as queueCanary } from "./canary.ts";
import {
  scoutChallengeRunRecomputeWorkflow as challengeRunRecompute,
  scoutDuelSeriesWorkflow as duelSeries,
  scoutHallBaselineWorkflow as hallBaseline,
} from "./progression.ts";
import { scoutCoachReviewWorkflow as coachReview } from "./coach/review.ts";
import { scoutClientMatchDispatchWorkflow as clientMatchDispatch } from "./client-match-dispatch.ts";
import {
  scoutMatchProcessingWorkflow as matchProcessing,
  scoutPostMatchDiscoveryWorkflow as postMatchDiscovery,
} from "./match.ts";
import {
  scoutPrematchDiscoveryWorkflow as prematchDiscovery,
  scoutPrematchGameWorkflow as prematchGame,
} from "./prematch.ts";
import {
  scoutLakeProjectionWorkflow as lakeProjection,
  scoutNotificationWorkflow as notification,
  scoutPipelineReconciliationWorkflow as pipelineReconciliation,
  scoutRecoveryBatchWorkflow as recoveryBatch,
} from "./durable.ts";
import {
  scoutCrawlFrontierPruneWorkflow as crawlFrontierPrune,
  scoutParticipantCrawlWorkflow as participantCrawl,
} from "./crawl.ts";
import {
  ScoutPersonalStoreInputSchema,
  type ScoutPersonalStoreInput,
} from "#src/personal-store-contracts.ts";
import { personalStoreActivities } from "./activity-options.ts";
import { setWorkflowPhase } from "#src/workflow-ui-interceptor.ts";
import { scoutRankRefreshWorkflow as rankRefresh } from "./rank-refresh/rank-refresh.ts";
import type {
  ScoutRankRefreshInput,
  ScoutRankRefreshResult,
} from "#src/rank-refresh-contracts.ts";
import { scoutSilentPostmatchBackfillWorkflow as silentPostmatchBackfill } from "./silent-postmatch-backfill.ts";

export async function scoutInitialHistoryWorkflow(
  input: ScoutInitialHistoryInput,
): Promise<{ status: ScoutWorkflowStatus; pagesProcessed: number }> {
  return await initialHistory(input);
}

export async function scoutExploreHistoryWorkflow(
  input: ScoutExploreHistoryInput,
): Promise<ScoutExploreHistoryResult> {
  return await exploreHistory(input);
}

export async function scoutExploreTimelineWorkflow(
  input: ScoutExploreTimelineInput,
): Promise<ScoutExploreTimelineResult> {
  return await exploreTimeline(input);
}

export async function scoutIngestionReconciliationWorkflow(
  input: ScoutIngestionReconciliationInput,
): Promise<ScoutWorkflowStatus> {
  return await ingestionReconciliation(input);
}

export async function scoutParticipantCrawlWorkflow(
  input: ScoutParticipantCrawlInput,
): Promise<ScoutParticipantCrawlResult> {
  return await participantCrawl(input);
}

export async function scoutCrawlFrontierPruneWorkflow(
  input: ScoutCrawlFrontierPruneInput,
): Promise<ScoutCrawlFrontierPruneResult> {
  return await crawlFrontierPrune(input);
}

export async function scoutRankRefreshWorkflow(
  input: ScoutRankRefreshInput,
): Promise<ScoutRankRefreshResult> {
  return await rankRefresh(input);
}

export async function scoutBackgroundJobWorkflow(
  input: ScoutBackgroundJobInput,
): Promise<ScoutWorkflowStatus> {
  return await backgroundJob(input);
}

export async function scoutChampionMasteryRefreshWorkflow(
  input: ScoutChampionMasteryRefreshInput,
): Promise<ScoutWorkflowStatus> {
  return await championMasteryRefresh(input);
}

export async function scoutReportLakeWorkflow(
  input: ScoutReportLakeInput,
): Promise<ScoutWorkflowStatus> {
  return await reportLake(input);
}

/**
 * One job on the store of people's own saved games. The Activity decides what
 * there is to do, so a run with nothing new ends at once.
 */
export async function scoutPersonalStoreWorkflow(
  rawInput: ScoutPersonalStoreInput,
): Promise<ScoutWorkflowStatus> {
  const input = ScoutPersonalStoreInputSchema.parse(rawInput);
  setWorkflowPhase(`**Phase:** personal store ${input.kind}`);
  await personalStoreActivities(input.stage).runPersonalStoreJob(input);
  return "completed";
}

export async function scoutReportRunWorkflow(
  input: ScoutReportRunInput,
): Promise<ScoutWorkflowStatus> {
  return await reportRun(input);
}

export async function scoutReportScheduleReconcilerWorkflow(
  input: ScoutReportScheduleReconcilerInput,
): Promise<{ status: ScoutWorkflowStatus; processed: number }> {
  return await reportScheduleReconciler(input);
}

export async function scoutInteractiveRunWorkflow(
  input: ScoutInteractiveRunInput,
): Promise<InteractiveOutcome> {
  return await interactiveRun(input);
}

export async function scoutQueueCanaryWorkflow(
  input: ScoutQueueCanaryInput,
): Promise<ScoutQueueCanaryProbeResult[]> {
  return await queueCanary(input);
}

export async function scoutHallBaselineWorkflow(
  input: ScoutHallBaselineInput,
): Promise<ScoutWorkflowStatus> {
  return await hallBaseline(input);
}

export async function scoutChallengeRunRecomputeWorkflow(
  input: ScoutChallengeRunRecomputeInput,
): Promise<ScoutWorkflowStatus> {
  return await challengeRunRecompute(input);
}

export async function scoutDuelSeriesWorkflow(
  input: ScoutDuelSeriesInput,
): Promise<ScoutWorkflowStatus> {
  return await duelSeries(input);
}

export async function scoutCoachReviewWorkflow(
  input: ScoutCoachReviewInput,
): Promise<ScoutCoachReviewResult> {
  return await coachReview(input);
}

export async function scoutPostMatchDiscoveryWorkflow(
  input: ScoutPostMatchDiscoveryInputEnvelope,
): Promise<ScoutPostMatchDiscoveryResultEnvelope> {
  return await postMatchDiscovery(input);
}

export async function scoutMatchProcessingWorkflow(
  input: ScoutMatchProcessingInputEnvelope,
): Promise<ScoutMatchProcessingResultEnvelope> {
  return await matchProcessing(input);
}

export async function scoutClientMatchDispatchWorkflow(
  input: ScoutClientMatchDispatchInputEnvelope,
): Promise<never> {
  return await clientMatchDispatch(input);
}

export async function scoutPrematchDiscoveryWorkflow(
  input: ScoutPrematchDiscoveryInputEnvelope,
): Promise<ScoutPrematchDiscoveryResultEnvelope> {
  return await prematchDiscovery(input);
}

export async function scoutPrematchGameWorkflow(
  input: ScoutPrematchGameInputEnvelope,
): Promise<ScoutPrematchGameResultEnvelope> {
  return await prematchGame(input);
}

export async function scoutNotificationWorkflow(
  input: ScoutNotificationInputEnvelope,
): Promise<ScoutNotificationResultEnvelope> {
  return await notification(input);
}

export async function scoutLakeProjectionWorkflow(
  input: ScoutLakeProjectionInputEnvelope,
): Promise<ScoutLakeProjectionResultEnvelope> {
  return await lakeProjection(input);
}

export async function scoutRecoveryBatchWorkflow(
  input: ScoutRecoveryBatchInputEnvelope,
): Promise<ScoutRecoveryBatchResultEnvelope> {
  return await recoveryBatch(input);
}

export async function scoutPipelineReconciliationWorkflow(
  input: ScoutPipelineReconciliationInputEnvelope,
): Promise<ScoutPipelineReconciliationResultEnvelope> {
  return await pipelineReconciliation(input);
}

export async function scoutSilentPostmatchBackfillWorkflow(
  input: ScoutSilentPostmatchBackfillInputEnvelope,
): Promise<ScoutSilentPostmatchBackfillResultEnvelope> {
  return await silentPostmatchBackfill(input);
}
