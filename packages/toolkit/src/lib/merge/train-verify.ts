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

// Older runs have usually done enough work that the failure evidence is
// worth keeping. Only restart during the first two attempts, even if main
// advances on every run. The age includes time waiting for a worker.
const EARLY_RESTART_SECONDS = 270;
const LIVE_WORK = new Set(["created", "pending", "running"]);

function attributionReady(work: MergeTrainWork, pipeline: WoodpeckerPipeline) {
  const gate = pipeline.workflows.find((w) => w.name === "train-gates");
  if (gate !== undefined) return gate.state === "success";
  // Only a single PR can intentionally omit the attribution workflow.
  const included = work.members.filter((m) => m.status === "included");
  return included.length === 1 && included[0]?.members.length === 1;
}

function cleanSiblingRun(
  work: MergeTrainWork,
  pipeline: WoodpeckerPipeline,
): boolean {
  if (
    !LIVE_WORK.has(pipeline.status) ||
    pipeline.commit !== work.trainSha ||
    (pipeline.finished ?? 0) !== 0 ||
    (pipeline.rerun_count ?? 0) !== 0 ||
    (pipeline.errors ?? []).some(
      (e) =>
        typeof e !== "object" ||
        e === null ||
        !("is_warning" in e) ||
        e.is_warning !== true,
    )
  )
    return false;

  const workflows = pipeline.workflows;
  if (new Set(workflows.map((w) => w.name)).size !== workflows.length)
    return false;
  const verify = workflows.find((w) => w.name === "verify");
  const complete = workflows.find((w) => w.name === "ci-complete");
  if (
    verify === undefined ||
    complete?.state !== "pending" ||
    !LIVE_WORK.has(verify.state)
  )
    return false;
  if (!attributionReady(work, pipeline)) return false;

  const clean = (item: { state: string; error?: string | undefined }) =>
    (item.error ?? "") === "" &&
    (LIVE_WORK.has(item.state) || item.state === "success");
  return workflows.every(
    (w) =>
      clean(w) &&
      (w.children ?? []).every((s) => clean(s) && s.exit_code === 0),
  );
}

export function restartAge(
  work: MergeTrainWork,
  pipeline: WoodpeckerPipeline,
): number | null {
  const { created } = pipeline;
  if (
    created === undefined ||
    created <= 0 ||
    work.attempt > 2 ||
    work.ejectEnabled !== true ||
    work.incidentId !== undefined ||
    work.flakeRetries !== 0 ||
    (work.infraRetries ?? 0) !== 0 ||
    !Number.isSafeInteger(created)
  )
    return null;

  const age = Math.floor(Date.now() / 1000) - created;
  return age >= 0 &&
    age <= EARLY_RESTART_SECONDS &&
    cleanSiblingRun(work, pipeline)
    ? age
    : null;
}
