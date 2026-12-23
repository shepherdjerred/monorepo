import {
  patched,
  proxyActivities,
  sleep,
  continueAsNew,
  ActivityCancellationType,
  ChildWorkflowCancellationType,
  ParentClosePolicy,
  startChild,
  WorkflowIdReusePolicy,
} from "@temporalio/workflow";
import { WorkflowExecutionAlreadyStartedError } from "@temporalio/common";
import type {
  SubtitleMaintenanceActivitiesV1,
  SubtitleMaintenanceJobV1,
  SubtitleMaintenanceModeV1,
} from "@shepherdjerred/media/subtitle-maintenance";
import type {
  MediaFileActivities,
  MediaNetworkActivities,
} from "@shepherdjerred/media/automation";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { findWithSubtitleLease } from "#workflows/media/subtitle-provider.ts";

/** Histories recorded before #6749 lack this marker and replay the retired
 * movie-scoped and upgrade-replacement paths. Those Activities no longer
 * exist; only completed legacy runs (retained histories) are expected, so the
 * contracts are typed locally. */
const SIMPLIFIED_SUBTITLES_PATCH = "media-subtitles-simplified-v1";
type LegacyMovieScope = {
  rootMediaId: string;
  mediaId: string;
  edition: string;
};
type LegacyJob = SubtitleMaintenanceJobV1 & { movieScope?: LegacyMovieScope };
type LegacyFound = Awaited<
  ReturnType<MediaNetworkActivities["findMediaSubtitles"]>
>;
type LegacyReplacementState = {
  state: string;
  receiptOutcome: string | null;
  reservationActive: boolean;
};
const legacyNetwork = proxyActivities<{
  findMovieSubtitlesV4: (input: unknown) => Promise<LegacyFound>;
  subtitleReplacementState: (input: unknown) => Promise<LegacyReplacementState>;
  beginAutomaticSubtitleReplacementV1: (input: unknown) => Promise<{
    replacementId: string;
    preparationOperationId: string;
  } | null>;
  approveAutomaticSubtitleReplacementV1: (
    input: unknown,
  ) => Promise<"waiting" | "protected" | "approved">;
}>({
  taskQueue: TASK_QUEUES.MEDIA_NETWORK,
  startToCloseTimeout: "2 minutes",
  scheduleToCloseTimeout: "10 minutes",
  retry: { maximumAttempts: 2 },
});
const legacyFiles = proxyActivities<{
  installMovieSubtitlesV4: (input: unknown) => Promise<{
    status: string;
    reason?: string;
  }>;
}>({
  taskQueue: TASK_QUEUES.MEDIA_FILES,
  startToCloseTimeout: "12 hours",
  scheduleToCloseTimeout: "13 hours",
  heartbeatTimeout: "1 minute",
  cancellationType: ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
  retry: { maximumAttempts: 2 },
});

const network = proxyActivities<
  SubtitleMaintenanceActivitiesV1 &
    Pick<MediaNetworkActivities, "findMediaSubtitles" | "finishMediaOperation">
>({
  taskQueue: TASK_QUEUES.MEDIA_NETWORK,
  startToCloseTimeout: "2 minutes",
  scheduleToCloseTimeout: "10 minutes",
  retry: { maximumAttempts: 2 },
});
const files = proxyActivities<
  Pick<MediaFileActivities, "installMediaSubtitles"> & {
    prepareSubtitleSpeechV1: (input: {
      subtitleId: string;
      operationId: string;
    }) => Promise<{ status: "prepared" | "blocked"; reason?: string }>;
  }
>({
  taskQueue: TASK_QUEUES.MEDIA_FILES,
  startToCloseTimeout: "12 hours",
  scheduleToCloseTimeout: "13 hours",
  heartbeatTimeout: "1 minute",
  cancellationType: ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
  retry: { maximumAttempts: 2 },
});

async function finish(
  job: SubtitleMaintenanceJobV1,
  reason: string | null,
  unknown = false,
) {
  await network.finishMediaOperation({
    operationId: job.operationId,
    status: unknown ? "reconciling" : "completed",
    reason,
  });
}
function subtitleInput(job: SubtitleMaintenanceJobV1) {
  return {
    operationId: job.operationId,
    assetId: job.assetId,
    language: job.language,
    recoveryEpoch: job.recoveryEpoch,
    targetAuthority: job.targetAuthority,
    ...(job.forced === undefined ? {} : { forced: job.forced }),
    ...(job.hearingImpaired === undefined
      ? {}
      : { hearingImpaired: job.hearingImpaired }),
    ...(job.upgradeV1 === undefined ? {} : { upgradeV1: job.upgradeV1 }),
  };
}
async function replaceLegacy(job: LegacyJob, candidateSubtitleId: string) {
  const prepared = await legacyNetwork.beginAutomaticSubtitleReplacementV1({
    job,
    candidateSubtitleId,
  });
  if (prepared === null)
    return finish(job, "subtitle_upgrade_authority_unavailable");
  const approvalInput = {
    job,
    candidateSubtitleId,
    replacementId: prepared.replacementId,
  };
  let approval =
    await legacyNetwork.approveAutomaticSubtitleReplacementV1(approvalInput);
  while (approval === "waiting") {
    await sleep("15 seconds");
    approval =
      await legacyNetwork.approveAutomaticSubtitleReplacementV1(approvalInput);
  }
  if (approval === "protected")
    return finish(job, "subtitle_upgrade_requires_review", true);
  const input = {
    replacementId: prepared.replacementId,
    operationId: prepared.preparationOperationId,
    ...(job.movieScope === undefined ? {} : { movieScope: job.movieScope }),
  };
  let state = await legacyNetwork.subtitleReplacementState(input);
  while (
    state.receiptOutcome === null &&
    ["preparing", "awaiting_review", "applying", "reconciling"].includes(
      state.state,
    )
  ) {
    await sleep("30 seconds");
    state = await legacyNetwork.subtitleReplacementState(input);
  }
  return finish(
    job,
    state.receiptOutcome === "installed"
      ? null
      : "subtitle_upgrade_not_applied",
    state.reservationActive,
  );
}
async function maintain(rawJob: SubtitleMaintenanceJobV1) {
  const legacy = !patched(SIMPLIFIED_SUBTITLES_PATCH);
  const job: LegacyJob = rawJob;
  const { movieScope } = job;
  const input = subtitleInput(job);
  const find = () =>
    legacy && movieScope !== undefined
      ? legacyNetwork.findMovieSubtitlesV4({
          ...input,
          schemaVersion: 4,
          scope: movieScope,
        })
      : network.findMediaSubtitles(input);
  let found = await findWithSubtitleLease(find);
  while (
    found.status === "waiting" &&
    found.reason === "subtitle_browser_pending"
  ) {
    await sleep("30 seconds");
    found = await findWithSubtitleLease(find);
  }
  if (found.status !== "found")
    return finish(
      job,
      found.reason,
      found.reason === "subtitle_download_outcome_unknown",
    );
  if (found.subtitleId === null)
    throw new Error("Found subtitle omitted its actual candidate");
  const prepared = await files.prepareSubtitleSpeechV1({
    operationId: job.operationId,
    subtitleId: found.subtitleId,
  });
  if (prepared.status !== "prepared")
    return finish(job, prepared.reason ?? "subtitle_speech_requires_review");
  if (legacy && job.upgradeV1 !== undefined)
    return replaceLegacy(job, found.subtitleId);
  const installed =
    legacy && movieScope !== undefined
      ? await legacyFiles.installMovieSubtitlesV4({
          schemaVersion: 4,
          operationId: job.operationId,
          subtitleId: found.subtitleId,
          assetId: job.assetId,
          scope: movieScope,
        })
      : await files.installMediaSubtitles({
          operationId: job.operationId,
          subtitleId: found.subtitleId,
        });
  return finish(
    job,
    installed.status === "installed"
      ? null
      : (installed.reason ?? installed.status),
  );
}

/** One durable operation owns each target's polling and native effect receipts. */
export async function maintainMediaSubtitleJobV1Workflow(
  job: SubtitleMaintenanceJobV1,
) {
  await maintain(job);
}

/** One bounded page per run; independent job Workflows retain pending work
 * after this planner returns, continues as new, or is cancelled. */
export async function maintainMediaSubtitlesV1Workflow(input: {
  mode: SubtitleMaintenanceModeV1;
  cursor?: string | null;
}) {
  const page = await network.listSubtitleMaintenanceV1({
    cursor: input.cursor ?? null,
  });
  for (const assetId of page.assetIds) {
    const jobs = await network.prepareSubtitleMaintenanceV1({
      assetId,
      mode: input.mode,
    });
    for (const job of jobs) {
      try {
        await startChild(maintainMediaSubtitleJobV1Workflow, {
          workflowId: `media-operation-${job.operationId}`,
          taskQueue: TASK_QUEUES.WORKFLOWS,
          args: [job],
          parentClosePolicy: ParentClosePolicy.ABANDON,
          cancellationType: ChildWorkflowCancellationType.ABANDON,
          workflowIdReusePolicy: WorkflowIdReusePolicy.REJECT_DUPLICATE,
          workflowExecutionTimeout: "24 hours",
        });
      } catch (error: unknown) {
        if (!(error instanceof WorkflowExecutionAlreadyStartedError))
          throw error;
      }
    }
  }
  if (page.nextCursor !== null)
    await continueAsNew<typeof maintainMediaSubtitlesV1Workflow>({
      mode: input.mode,
      cursor: page.nextCursor,
    });
}
