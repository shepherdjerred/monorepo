import { setTimeout as pause } from "node:timers/promises";
import type {
  MergeTrainMember,
  MergeTrainMemberLandResult,
  MergeTrainOutcome,
  MergeTrainWork,
} from "@shepherdjerred/ops-model/merge-train.ts";
import type { MainStatus } from "#lib/ci/main.ts";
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
  checkoutOomRetry,
  pipelinePassed,
  restartAge,
  sameRun,
  pipelineCiWindow,
  resolveFailedTrainPipeline,
  workspaceCollisionRetry,
} from "./train-verify.ts";
import { deleteBranchRef, type TrainGitApi } from "./train-assemble.ts";
import {
  landEntry,
  type EntryLandIO,
  type EntryOutcome,
} from "./train-land-stack.ts";
import { mainVerificationReady } from "./train-main-gate.ts";
import { readMemberMergedCommits } from "./train-reconcile.ts";

export type TrainLandIO = Omit<EntryLandIO, "sleep" | "readMergedCommits"> & {
  send: TrainGitApi["send"];
  mainStatus: () => Promise<MainStatus>;
  trainPipeline: (
    branch: string,
    sha: string,
  ) => Promise<{ pipeline: WoodpeckerPipeline; url: string } | null>;
  cancelTrainPipeline?: (
    branch: string,
    sha: string,
    number?: number,
  ) => Promise<void>;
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

async function restartYoungSibling(
  work: MergeTrainWork,
  pipeline: WoodpeckerPipeline,
  io: TrainLandIO,
  currentMain: string,
): Promise<MergeTrainOutcome | null> {
  const { branchName, trainSha } = work;
  if (
    branchName === null ||
    trainSha === null ||
    io.cancelTrainPipeline === undefined ||
    restartAge(work, pipeline) === null
  )
    return null;
  const main = await io.mainStatus();
  if (main.state === "red" || main.headSha !== currentMain) return null;
  // A failure, completion or provider rerun may arrive while checking main.
  const fresh = await io.trainPipeline(branchName, trainSha);
  if (fresh === null || !sameRun(pipeline, fresh.pipeline)) return null;
  const age = restartAge(work, fresh.pipeline);
  if (age === null) return null;
  try {
    await io.cancelTrainPipeline(branchName, trainSha, pipeline.number);
  } catch {
    // The run can finish between observation and cancellation. Keep its
    // branch and inspect the actual result on the next verification poll.
    return null;
  }
  await bestEffortDeleteTrainBranch(work, io);
  return {
    kind: "stale-base",
    newBaseSha: currentMain,
    reason: `Restarting Merge Train CI #${String(pipeline.number)} after ${String(age)}s because a sibling landed on ${currentMain.slice(0, 10)}.`,
  };
}

/** Keep the branch until Woodpecker confirms the failure and main recovers.
 * Cancellation stops the remaining work. It never authorizes reassembly. */
async function handleCheckoutOom(
  work: MergeTrainWork,
  found: { readonly pipeline: WoodpeckerPipeline; readonly url: string },
  io: TrainLandIO,
  currentMain: string,
): Promise<MergeTrainOutcome | null> {
  const { branchName } = work;
  const { pipeline, url } = found;
  const proof = checkoutOomRetry(work, pipeline, currentMain);
  if (proof === null || branchName === null) return null;
  const main = await io.mainStatus();
  const hold: MergeTrainOutcome = {
    kind: "pending",
    reason:
      main.state === "red"
        ? "Main is red. Holding the train after a checkout OOM."
        : "Waiting for Woodpecker to confirm the checkout OOM.",
    pipelineUrl: url,
  };
  const running = pipeline.status === "running";
  if (main.headSha !== currentMain || (!running && main.state === "red"))
    return hold;

  // A new run, a changed verdict or a second failure can arrive while
  // checking main. Never cancel by branch alone or discard that evidence.
  const fresh = await io.trainPipeline(branchName, pipeline.commit);
  if (
    fresh === null ||
    !sameRun(pipeline, fresh.pipeline) ||
    fresh.pipeline.status !== pipeline.status ||
    checkoutOomRetry(work, fresh.pipeline, currentMain)?.uuid !== proof.uuid
  )
    return hold;
  if (running) {
    try {
      await io.cancelTrainPipeline?.(
        branchName,
        pipeline.commit,
        pipeline.number,
      );
    } catch {
      // A lost race or a rejected request leaves this train under observation.
    }
    return hold;
  }
  await bestEffortDeleteTrainBranch(work, io);
  return proof.retry;
}

async function handleRunningTrainPipeline(
  work: MergeTrainWork,
  found: { readonly pipeline: WoodpeckerPipeline; readonly url: string },
  io: TrainLandIO,
  currentMain: string,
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
  const collision = workspaceCollisionRetry(work, pipeline, currentMain);
  if (collision !== null) return collision;
  const baseReason = `Merge Train CI #${String(pipeline.number)} failed early (${earlyFailures.join(", ")})`;
  return {
    kind: "ci-failed",
    ...(triage.isolateBatchId === undefined
      ? {}
      : { isolateBatchId: triage.isolateBatchId }),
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
  // A known sibling lets us preserve failures and late results on the old base.
  const siblingLanded =
    currentMain !== work.baseSha && currentMain === work.siblingLandedTip;
  if (!siblingLanded && currentMain !== work.baseSha) {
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
  const restart =
    (await handleCheckoutOom(work, found, io, currentMain)) ??
    (siblingLanded
      ? await restartYoungSibling(work, found.pipeline, io, currentMain)
      : null);
  if (restart !== null) return restart;
  const { pipeline, url } = found;
  if (["created", "pending", "running"].includes(pipeline.status)) {
    return handleRunningTrainPipeline(work, found, io, currentMain);
  }
  if (pipelinePassed(pipeline)) {
    if (siblingLanded) {
      await cleanupStaleTrain(work, io);
      return {
        kind: "stale-base",
        newBaseSha: currentMain,
        reason: `Merge Train CI #${String(pipeline.number)} passed, but another train landed first; re-assembling onto ${currentMain.slice(0, 10)}.`,
      };
    }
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

function memberResult(
  batchId: string,
  outcome: EntryOutcome,
): MergeTrainMemberLandResult {
  if (outcome.kind === "landed") {
    return {
      batchId,
      status: "landed",
      commits: outcome.commits,
      githubRequestId: outcome.githubRequestId,
      ...(outcome.reason === undefined ? {} : { reason: outcome.reason }),
    };
  }
  return {
    batchId,
    status: outcome.kind === "needs_action" ? "needs_action" : "aborted",
    commits: [],
    reason: outcome.reason,
    ...(outcome.kind === "not_sent"
      ? {}
      : { githubRequestId: outcome.githubRequestId }),
  };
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

  const entryIO = {
    ...io,
    sleep: io.sleep ?? ((ms: number) => pause(ms)),
    readMergedCommits: (entry: MergeTrainMember, parentSha: string) =>
      readMemberMergedCommits(entry, parentSha, io),
  };
  const active = work.members.filter((member) => member.status === "included");
  const results: MergeTrainMemberLandResult[] = [];
  const landed: number[] = [];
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
    const outcome = await landEntry(entry, parentSha, entryIO, landed);
    // Nothing from this claim reached GitHub: keep the verified train.
    if (outcome.kind === "not_sent" && results.length === 0) {
      return { kind: "pending", reason: outcome.reason };
    }
    results.push(memberResult(entry.batchId, outcome));
    if (outcome.kind === "unknown") {
      return {
        kind: "unknown",
        reason: outcome.reason,
        memberResults: results,
      };
    }
    if (outcome.kind === "landed") {
      parentSha = outcome.tipSha;
      landed.push(...entry.members.map(({ pr }) => pr));
    } else halted = true;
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
