import type {
  MergeTrainOutcome,
  MergeTrainWork,
} from "@shepherdjerred/ops-model/merge-train.ts";
import type { WoodpeckerPipeline } from "#lib/woodpecker/ci.ts";
import type { MainStatus } from "#lib/ci/main.ts";
import {
  disjointLaneFlakeRetryReason,
  enrichSingleBatchFailureReason,
  failedNonCompletionWorkflows,
  shouldDeferEarlyFailureForDisjointLane,
} from "./train-diagnostics.ts";
import { triageFailedTrain, type TrainTriageIO } from "./train-triage.ts";
import {
  canDiagnoseDuringPublication,
  interruptedTrain,
  workspaceCollisionRetry,
} from "./train-verify.ts";

function pipelineCiWindow({ started = 0, finished = 0 }: WoodpeckerPipeline) {
  if (started <= 0 || finished < started) return;
  return {
    startedAt: new Date(started * 1000).toISOString(),
    finishedAt: new Date(finished * 1000).toISOString(),
  };
}

type Found = { pipeline: WoodpeckerPipeline; url: string };

type VerificationIO = TrainTriageIO & {
  mainStatus: () => Promise<MainStatus>;
  cleanupStale: () => Promise<void>;
  deleteTrainBranch: () => Promise<void>;
  failingStepSummary?: (pipeline: WoodpeckerPipeline) => Promise<string | null>;
};

export async function resolveTrainVerification(
  work: MergeTrainWork,
  found: Found,
  currentMain: string,
  io: VerificationIO,
): Promise<MergeTrainOutcome> {
  const { pipeline, url } = found;
  if (
    pipeline.status === "success" &&
    pipeline.workflows.some(
      (w) => w.name === "ci-complete" && w.state === "success",
    )
  ) {
    const ci = pipelineCiWindow(pipeline);
    if (work.baseSha === currentMain)
      return { kind: "verified", pipelineUrl: url, ci };
    await io.cleanupStale();
    return {
      kind: "stale-base",
      newBaseSha: currentMain,
      ...(work.evidenceEnabled === true
        ? { stalePass: { pipelineUrl: url, ci } }
        : {}),
      reason: `Merge Train CI #${String(pipeline.number)} passed, but another train landed first; re-assembling onto ${currentMain.slice(0, 10)}.`,
    };
  }

  const early = ["created", "pending", "running"].includes(pipeline.status);
  const failures = early
    ? failedNonCompletionWorkflows(pipeline).slice(0, 5)
    : pipeline.workflows
        .filter((w) => w.state !== "success")
        .map((w) => w.name)
        .slice(0, 5);
  if (early && failures.length === 0)
    return {
      kind: "pending",
      reason: `Running combined Merge Train CI (#${String(pipeline.number)})`,
      pipelineUrl: url,
    };
  const { retry, configError } = interruptedTrain(work, pipeline, currentMain);
  if (retry !== null) {
    await io.cleanupStale();
    return retry;
  }
  const main = await io.mainStatus();
  if (
    main.state === "red" &&
    work.incidentId === undefined &&
    (early || !canDiagnoseDuringPublication(main, currentMain, work, pipeline))
  ) {
    return {
      kind: "pending",
      reason:
        "Main is red; holding train verification instead of bisecting clean PRs.",
      pipelineUrl: url,
    };
  }
  return diagnoseFailure(work, found, io, {
    currentMain,
    early,
    failures,
    configError,
  });
}

async function diagnoseFailure(
  work: MergeTrainWork,
  { pipeline, url }: Found,
  io: VerificationIO,
  failure: {
    currentMain: string;
    early: boolean;
    failures: string[];
    configError: boolean;
  },
): Promise<MergeTrainOutcome> {
  const { currentMain, early, failures, configError } = failure;
  // For a still-running job, collect and preserve failure evidence before
  // stopping it. A terminal workspace collision already has its full report.
  const collision = workspaceCollisionRetry(work, pipeline, currentMain);
  if (!early && collision !== null) {
    await io.cleanupStale();
    return collision;
  }

  async function retryFlake(reason: string): Promise<MergeTrainOutcome> {
    await io.cleanupStale();
    return {
      kind: "stale-base",
      newBaseSha: early ? work.baseSha : currentMain,
      flakeRetry: true,
      reason,
    };
  }

  const triage = await triageFailedTrain(work, pipeline, io);
  if (triage.kind === "retry") return retryFlake(triage.reason);
  const flake = early
    ? null
    : await disjointLaneFlakeRetryReason(work, pipeline, io.read);
  if (flake !== null) return retryFlake(flake);
  if (
    early &&
    shouldDeferEarlyFailureForDisjointLane(work, pipeline, failures)
  ) {
    return {
      kind: "pending",
      reason: `Waiting for verify to settle before evaluating disjoint-lane retry (#${String(pipeline.number)})`,
      pipelineUrl: url,
    };
  }
  await (early ? io.cleanupStale() : io.deleteTrainBranch());
  if (collision !== null) return collision;
  const summary =
    failures.length > 0 ? failures.join(", ") : `status ${pipeline.status}`;
  const baseReason = `Merge Train CI #${String(pipeline.number)} failed${early ? " early" : ""} (${summary})`;
  const { note, isolateBatchId } = triage;
  return {
    kind: "ci-failed",
    ...(isolateBatchId === undefined ? {} : { isolateBatchId }),
    reason: await enrichSingleBatchFailureReason(
      work,
      baseReason + note,
      pipeline,
      io.failingStepSummary,
    ),
    pipelineUrl: url,
    ci: pipelineCiWindow(pipeline),
    ...(configError ? { configError: true } : {}),
  };
}
