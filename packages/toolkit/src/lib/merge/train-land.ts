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
  sleep?: (ms: number) => Promise<void>;
};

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

function pipelineCiWindow(pipeline: WoodpeckerPipeline) {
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
  if (work.branchName !== null && work.trainSha !== null) {
    try {
      await io.cancelTrainPipeline?.(work.branchName, work.trainSha);
    } catch {
      // Best-effort cancellation; bisection proceeds even if Woodpecker stop fails.
    }
  }
  await bestEffortDeleteTrainBranch(work, io);
  return {
    kind: "ci-failed",
    reason: `Merge Train CI #${String(pipeline.number)} failed early (${earlyFailures.join(", ")})`,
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
  const { pipeline, url } = found;
  const ci = pipelineCiWindow(pipeline);
  if (["created", "pending", "running"].includes(pipeline.status)) {
    return handleRunningTrainPipeline(work, found, io);
  }
  const complete = pipeline.workflows.some(
    (workflow) =>
      workflow.name === "ci-complete" && workflow.state === "success",
  );
  if (complete && pipeline.status === "success") {
    return { kind: "verified", pipelineUrl: url, ci };
  }
  if (
    isTransientTrainInfraFailure(pipeline) &&
    work.attempt < MAX_INFRA_RETRY_ATTEMPTS
  ) {
    await cleanupStaleTrain(work, io);
    return {
      kind: "stale-base",
      newBaseSha: currentMain,
      reason: `Merge Train CI #${String(pipeline.number)} ended with transient status ${pipeline.status} before any workflow failed; re-assembling automatically (attempt ${String(work.attempt + 1)}/${String(MAX_INFRA_RETRY_ATTEMPTS)}).`,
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
  const failedNames = pipeline.workflows
    .filter((workflow) => workflow.state !== "success")
    .map((workflow) => workflow.name)
    .slice(0, 5);
  const summary =
    failedNames.length > 0
      ? failedNames.join(", ")
      : `status ${pipeline.status}`;
  await bestEffortDeleteTrainBranch(work, io);
  return {
    kind: "ci-failed",
    reason: `Merge Train CI #${String(pipeline.number)} failed (${summary})`,
    pipelineUrl: url,
    ci,
  };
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
