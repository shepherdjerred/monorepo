import type {
  MergeTrainOutcome,
  MergeTrainWork,
} from "@shepherdjerred/ops-model/merge-train.ts";
import type { MainStatus } from "#lib/ci/main.ts";
import type { GitHubRead } from "#lib/git-spice/merge-stack.ts";
import type { WoodpeckerPipeline } from "#lib/woodpecker/ci.ts";
import {
  disjointLaneFlakeRetryReason,
  enrichSingleBatchFailureReason,
} from "./train-diagnostics.ts";
import { triageFailedTrain, type TrainTriageIO } from "./train-triage.ts";

const MAX_INFRA_RETRY_ATTEMPTS = 3;

function isTransientTrainInfraFailure(pipeline: WoodpeckerPipeline): boolean {
  const hasWorkflowFailure = pipeline.workflows.some(
    (workflow) => workflow.state === "failure" || workflow.state === "error",
  );
  if (hasWorkflowFailure) return false;
  return (
    pipeline.status === "killed" ||
    pipeline.status === "canceled" ||
    (pipeline.status === "error" && pipeline.workflows.length === 0)
  );
}

export function pipelineCiWindow(pipeline: WoodpeckerPipeline) {
  const { started, finished } = pipeline;
  if (
    started === undefined ||
    finished === undefined ||
    started <= 0 ||
    finished < started
  )
    return;
  return {
    startedAt: new Date(started * 1000).toISOString(),
    finishedAt: new Date(finished * 1000).toISOString(),
  };
}

/** Assemble again after CI ended before any workflow failed, a few times. */
function infraRetry(
  work: MergeTrainWork,
  pipeline: WoodpeckerPipeline,
  currentMain: string,
  configError: boolean,
): MergeTrainOutcome | null {
  // Ejecting also raises `attempt`, so a Hub that ejects counts these apart.
  const separate = work.ejectEnabled === true;
  const attempt = separate ? (work.infraRetries ?? 0) + 1 : work.attempt;
  if (
    attempt >= MAX_INFRA_RETRY_ATTEMPTS ||
    !isTransientTrainInfraFailure(pipeline)
  )
    return null;
  return {
    kind: "stale-base",
    newBaseSha: currentMain,
    ...(separate ? { infraRetry: true } : {}),
    ...(configError ? { configError: true } : {}),
    reason: `Merge Train CI #${String(pipeline.number)} ended with transient status ${pipeline.status} before any workflow failed; re-assembling automatically (attempt ${String(attempt + 1)}/${String(MAX_INFRA_RETRY_ATTEMPTS)}).`,
  };
}

export async function resolveFailedTrainPipeline(
  work: MergeTrainWork,
  found: { readonly pipeline: WoodpeckerPipeline; readonly url: string },
  currentMain: string,
  deps: {
    readonly mainStatus: () => Promise<MainStatus>;
    readonly read: GitHubRead;
    readonly cleanupStale: () => Promise<void>;
    readonly deleteTrainBranch: () => Promise<void>;
    readonly failingStepSummary?:
      | ((pipeline: WoodpeckerPipeline) => Promise<string | null>)
      | undefined;
    readonly failedStepLogs?: TrainTriageIO["failedStepLogs"];
  },
): Promise<MergeTrainOutcome> {
  const { pipeline, url } = found;
  const ci = pipelineCiWindow(pipeline);
  const configError =
    pipeline.status === "error" && pipeline.workflows.length === 0;
  const retry = infraRetry(work, pipeline, currentMain, configError);
  if (retry !== null) {
    await deps.cleanupStale();
    return retry;
  }
  const main = await deps.mainStatus();
  if (main.state === "red" && work.incidentId === undefined) {
    return {
      kind: "pending",
      reason:
        "Main is red; holding train verification instead of bisecting clean PRs.",
      pipelineUrl: url,
    };
  }
  const triage = await triageFailedTrain(work, pipeline, deps);
  const flakeRetryReason =
    triage.kind === "retry"
      ? triage.reason
      : await disjointLaneFlakeRetryReason(work, pipeline, deps.read);
  if (flakeRetryReason !== null) {
    await deps.cleanupStale();
    return {
      kind: "stale-base",
      newBaseSha: currentMain,
      flakeRetry: true,
      reason: flakeRetryReason,
    };
  }
  const failedNames = pipeline.workflows
    .filter((workflow) => workflow.state !== "success")
    .map((workflow) => workflow.name)
    .slice(0, 5);
  const summary =
    failedNames.length > 0
      ? failedNames.join(", ")
      : `status ${pipeline.status}`;
  const baseReason = `Merge Train CI #${String(pipeline.number)} failed (${summary})`;
  await deps.deleteTrainBranch();
  return {
    kind: "ci-failed",
    ...(triage.kind === "proceed" && triage.isolateBatchId !== undefined
      ? { isolateBatchId: triage.isolateBatchId }
      : {}),
    reason: await enrichSingleBatchFailureReason(
      work,
      `${baseReason}${triage.kind === "proceed" ? triage.note : ""}`,
      pipeline,
      deps.failingStepSummary,
    ),
    pipelineUrl: url,
    ci,
    ...(configError ? { configError: true } : {}),
  };
}
