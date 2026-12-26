import { setTimeout as pause } from "node:timers/promises";
import type {
  MergeTrainMember,
  MergeTrainMemberLandResult,
  MergeTrainOutcome,
  MergeTrainWork,
} from "@shepherdjerred/ops-model/merge-train.ts";
import type { MainStatus } from "#lib/ci/main.ts";
import {
  submitNativeMerge,
  type PutMerge,
} from "#lib/git-spice/merge-async.ts";
import type { WoodpeckerPipeline } from "#lib/woodpecker/ci.ts";
import {
  enrichSingleBatchFailureReason,
  shouldDeferEarlyFailureForDisjointLane,
} from "./train-diagnostics.ts";
import {
  ejectFromTrain,
  triageFailedTrain,
  type TrainTriageIO,
} from "./train-triage.ts";
import {
  pipelineCiWindow,
  resolveFailedTrainPipeline,
} from "./train-verify.ts";
import { deleteBranchRef, type TrainGitApi } from "./train-assemble.ts";
import {
  awaitNativeMerge,
  type SingleEntryOutcome,
} from "./train-land-stack.ts";
import { mainVerificationReady } from "./train-main-gate.ts";
import { readMemberMergedCommits } from "./train-reconcile.ts";

export type TrainLandIO = TrainGitApi & {
  put: PutMerge;
  mainStatus: () => Promise<MainStatus>;
  mergeCommit: (pr: number) => Promise<string | null>;
  trainPipeline: (
    branch: string,
    sha: string,
  ) => Promise<{ pipeline: WoodpeckerPipeline; url: string } | null>;
  cancelTrainPipeline?: (branch: string, sha: string) => Promise<void>;
  failingStepSummary?: (pipeline: WoodpeckerPipeline) => Promise<string | null>;
  failedStepLogs?: TrainTriageIO["failedStepLogs"];
  sleep?: (ms: number) => Promise<void>;
};

function earlyFailedWorkflows(pipeline: WoodpeckerPipeline): string[] {
  return pipeline.workflows
    .filter(
      (workflow) =>
        workflow.name !== "ci-complete" &&
        (workflow.state === "failure" || workflow.state === "error"),
    )
    .map((workflow) => workflow.name)
    .slice(0, 5);
}

async function bestEffortDeleteTrainBranch(
  work: MergeTrainWork,
  io: TrainLandIO,
): Promise<void> {
  if (work.branchName === null) return;
  try {
    await deleteBranchRef(io, work.branchName);
  } catch {
    // Hub's dedicated cleanup work and the orphan ref reaper retry asynchronously.
  }
}
async function cleanupStaleTrain(
  work: MergeTrainWork,
  io: TrainLandIO,
): Promise<void> {
  if (work.branchName !== null && work.trainSha !== null) {
    try {
      await io.cancelTrainPipeline?.(work.branchName, work.trainSha);
    } catch {
      // Best-effort cancellation; stale train re-assembly proceeds regardless.
    }
  }
  await bestEffortDeleteTrainBranch(work, io);
}

async function handleRunningTrainPipeline(
  work: MergeTrainWork,
  found: { readonly pipeline: WoodpeckerPipeline; readonly url: string },
  io: TrainLandIO,
): Promise<MergeTrainOutcome> {
  const { pipeline, url } = found;
  const earlyFailures = earlyFailedWorkflows(pipeline);
  if (earlyFailures.length === 0) {
    return {
      kind: "pending",
      reason: `Running combined Merge Train CI (#${String(pipeline.number)})`,
      pipelineUrl: url,
    };
  }
  const main = await io.mainStatus();
  if (main.state === "red" && work.incidentId === undefined) {
    return {
      kind: "pending",
      reason:
        "Main is red; holding train verification instead of bisecting clean PRs.",
      pipelineUrl: url,
    };
  }
  const triage = await triageFailedTrain(work, pipeline, io);
  if (triage.kind === "retry") {
    await cleanupStaleTrain(work, io);
    return {
      kind: "stale-base",
      newBaseSha: work.baseSha,
      flakeRetry: true,
      reason: triage.reason,
    };
  }
  if (shouldDeferEarlyFailureForDisjointLane(work, pipeline, earlyFailures)) {
    return {
      kind: "pending",
      reason: `Waiting for verify to settle before evaluating disjoint-lane retry (#${String(pipeline.number)})`,
      pipelineUrl: url,
    };
  }
  await cleanupStaleTrain(work, io);
  const baseReason = `Merge Train CI #${String(pipeline.number)} failed early (${earlyFailures.join(", ")})`;
  return {
    kind: "ci-failed",
    reason: await enrichSingleBatchFailureReason(
      work,
      `${baseReason}${triage.note}`,
      pipeline,
      io.failingStepSummary,
    ),
    pipelineUrl: url,
    ci: pipelineCiWindow(pipeline),
  };
}

export async function verifyTrain(
  work: MergeTrainWork,
  io: TrainLandIO,
): Promise<MergeTrainOutcome> {
  const currentMain = await io.main();
  if (currentMain !== work.baseSha) {
    await cleanupStaleTrain(work, io);
    return {
      kind: "stale-base",
      newBaseSha: currentMain,
      reason: `Main advanced to ${currentMain.slice(0, 10)} during verification; re-assembling automatically.`,
    };
  }
  if (work.branchName === null || work.trainSha === null) {
    return {
      kind: "stale-base",
      newBaseSha: currentMain,
      reason: "Missing train branch or commit SHA; re-assembling.",
    };
  }
  const found = await io.trainPipeline(work.branchName, work.trainSha);
  if (found === null) {
    return {
      kind: "pending",
      reason: `Waiting for Woodpecker to start verification on ${work.branchName}`,
    };
  }
  const eject = await ejectFromTrain(work, found, io.failedStepLogs);
  if (eject !== null) {
    if (eject.kind === "eject") await cleanupStaleTrain(work, io);
    return eject;
  }
  const { pipeline, url } = found;
  if (["created", "pending", "running"].includes(pipeline.status)) {
    return handleRunningTrainPipeline(work, found, io);
  }
  const complete = pipeline.workflows.some(
    (workflow) =>
      workflow.name === "ci-complete" && workflow.state === "success",
  );
  if (complete && pipeline.status === "success") {
    return {
      kind: "verified",
      pipelineUrl: url,
      ci: pipelineCiWindow(pipeline),
    };
  }
  return resolveFailedTrainPipeline(work, found, currentMain, {
    mainStatus: io.mainStatus,
    read: io.read,
    cleanupStale: () => cleanupStaleTrain(work, io),
    deleteTrainBranch: () => bestEffortDeleteTrainBranch(work, io),
    failingStepSummary: io.failingStepSummary,
    failedStepLogs: io.failedStepLogs,
  });
}

async function landSingleEntry(
  entry: MergeTrainMember,
  parentSha: string,
  io: TrainLandIO,
  sleep: (ms: number) => Promise<void>,
): Promise<SingleEntryOutcome> {
  const top = entry.members.at(-1);
  if (top === undefined) {
    return {
      kind: "needs_action",
      reason: "Batch has no PR members",
      githubRequestId: null,
    };
  }
  const submitted = await submitNativeMerge(
    top,
    io.put,
    async () => {
      const readback = await readMemberMergedCommits(entry, parentSha, io);
      return readback === null
        ? { kind: "unknown", reason: "Could not verify merged commit chain" }
        : { kind: "merged", commits: readback.commits };
    },
    { bypassRules: entry.members.length === 1 },
  );
  if (submitted.kind === "needs-action") {
    return {
      kind: "needs_action",
      reason: submitted.reason,
      githubRequestId: null,
    };
  }
  if (submitted.kind === "merged") {
    const tip = submitted.commits.at(-1);
    if (tip === undefined) {
      return {
        kind: "unknown",
        reason: "Missing merged commit SHA",
        githubRequestId: null,
      };
    }
    return {
      kind: "landed",
      commits: submitted.commits,
      tipSha: tip,
      githubRequestId: null,
    };
  }
  if (submitted.kind !== "submitted") {
    return {
      kind: "unknown",
      reason:
        "reason" in submitted
          ? submitted.reason
          : "Uncertain GitHub dispatch during Merge Train landing",
      githubRequestId: null,
    };
  }
  const { githubRequestId } = submitted;
  const settled = await awaitNativeMerge(top, githubRequestId, io.read, sleep);
  if (settled.status === "failed") {
    return {
      kind: "needs_action",
      reason: `GitHub rejected Merge Train landing (${settled.message})`,
      githubRequestId,
    };
  }
  if (settled.status !== "merged") {
    return {
      kind: "unknown",
      reason: "Timed out waiting for GitHub merge-async completion",
      githubRequestId,
    };
  }
  const readback = await readMemberMergedCommits(entry, parentSha, io);
  if (readback === null || readback.tipSha !== settled.sha) {
    return {
      kind: "unknown",
      reason: "Merged commit chain did not match verified Merge Train tree",
      githubRequestId,
    };
  }
  return {
    kind: "landed",
    commits: readback.commits,
    tipSha: readback.tipSha,
    githubRequestId,
  };
}

function checkMainLandingGate(
  work: MergeTrainWork,
  main: MainStatus,
): MergeTrainOutcome | null {
  if (main.headSha !== work.baseSha) {
    return {
      kind: "stale-base",
      newBaseSha: main.headSha,
      reason: `Main moved to ${main.headSha.slice(0, 10)} before landing; re-assembling automatically.`,
    };
  }
  if (work.incidentId !== undefined && main.state === "red") return null;
  const gate = mainVerificationReady(main);
  return gate.ready ? null : { kind: "pending", reason: gate.reason };
}

/** Mode B2 lander: lands all verified train members sequentially via native
 * GitHub merge-async while holding the single-writer lock. */
export async function landTrain(
  work: MergeTrainWork,
  io: TrainLandIO,
): Promise<MergeTrainOutcome> {
  const blocked = checkMainLandingGate(work, await io.mainStatus());
  if (blocked !== null) {
    if (blocked.kind === "stale-base") {
      await bestEffortDeleteTrainBranch(work, io);
    }
    return blocked;
  }

  const sleep = io.sleep ?? ((ms: number) => pause(ms));
  const active = work.members.filter((member) => member.status === "included");
  const results: MergeTrainMemberLandResult[] = [];
  let parentSha = work.baseSha;
  let halted = false;

  for (const entry of active) {
    if (halted) {
      results.push({
        batchId: entry.batchId,
        status: "aborted",
        commits: [],
        reason: "Deferred to next Merge Train after earlier landing stop",
      });
      continue;
    }
    const outcome = await landSingleEntry(entry, parentSha, io, sleep);
    if (outcome.kind === "landed") {
      parentSha = outcome.tipSha;
      results.push({
        batchId: entry.batchId,
        status: "landed",
        commits: outcome.commits,
        githubRequestId: outcome.githubRequestId,
      });
      continue;
    }
    if (outcome.kind === "needs_action") {
      halted = true;
      results.push({
        batchId: entry.batchId,
        status: "needs_action",
        commits: [],
        githubRequestId: outcome.githubRequestId,
        reason: outcome.reason,
      });
      continue;
    }
    results.push({
      batchId: entry.batchId,
      status: "aborted",
      commits: [],
      githubRequestId: outcome.githubRequestId,
      reason: outcome.reason,
    });
    return {
      kind: "unknown",
      reason: outcome.reason,
      memberResults: results,
    };
  }

  await bestEffortDeleteTrainBranch(work, io);
  const landedCount = results.filter((item) => item.status === "landed").length;
  return {
    kind: "landed",
    reason:
      landedCount > 0
        ? `Landed ${String(landedCount)}/${String(active.length)} batch(es) onto main; awaiting main CI proof.`
        : "No train batches could land on GitHub.",
    memberResults: results,
  };
}
