import { setTimeout as pause } from "node:timers/promises";
import type {
  MergeTrainMember,
  MergeTrainMemberLandResult,
  MergeTrainOutcome,
  MergeTrainWork,
} from "@shepherdjerred/ops-model/merge-train.ts";
import { z } from "zod";
import type { MainStatus } from "#lib/ci/main.ts";
import { SourceGitCommitSchema } from "#lib/ci/source-proof.ts";
import {
  nativeMergeResult,
  submitNativeMerge,
  type PutMerge,
} from "#lib/git-spice/merge-async.ts";
import {
  LandingPullSchema,
  pullPath,
  type GitHubRead,
} from "#lib/git-spice/merge-stack.ts";
import type { WoodpeckerPipeline } from "#lib/woodpecker/ci.ts";
import { commitPath, linear } from "./preflight.ts";
import { deleteBranchRef, type TrainGitApi } from "./train-assemble.ts";

const landedCommit = SourceGitCommitSchema.extend({
  parents: z.array(z.object({ sha: z.string() })).length(1),
});

export type TrainLandIO = TrainGitApi & {
  put: PutMerge;
  mainStatus: () => Promise<MainStatus>;
  mergeCommit: (pr: number) => Promise<string | null>;
  trainPipeline: (
    branch: string,
    sha: string,
  ) => Promise<{ pipeline: WoodpeckerPipeline; url: string } | null>;
  sleep?: (ms: number) => Promise<void>;
};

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

export async function verifyTrain(
  work: MergeTrainWork,
  io: TrainLandIO,
): Promise<MergeTrainOutcome> {
  const currentMain = await io.main();
  if (currentMain !== work.baseSha) {
    if (work.branchName !== null) {
      try {
        await deleteBranchRef(io, work.branchName);
      } catch {
        // Cleanup will retry asynchronously if delete fails here.
      }
    }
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
  if (pipeline.status === "pending" || pipeline.status === "running") {
    return {
      kind: "pending",
      reason: `Running combined Merge Train CI (#${String(pipeline.number)})`,
      pipelineUrl: url,
    };
  }
  const complete = pipeline.workflows.some(
    (workflow) =>
      workflow.name === "ci-complete" && workflow.state === "success",
  );
  if (complete && pipeline.status === "success") {
    return { kind: "verified", pipelineUrl: url, ci };
  }
  const failedNames = pipeline.workflows
    .filter((workflow) => workflow.state !== "success")
    .map((workflow) => workflow.name)
    .slice(0, 5);
  const summary =
    failedNames.length > 0
      ? failedNames.join(", ")
      : `status ${pipeline.status}`;
  return {
    kind: "ci-failed",
    reason: `Merge Train CI #${String(pipeline.number)} failed (${summary})`,
    pipelineUrl: url,
    ci,
  };
}

async function readMemberMergedCommits(
  entry: MergeTrainMember,
  parentSha: string,
  io: Pick<TrainLandIO, "read" | "mergeCommit">,
): Promise<{ commits: string[]; tipSha: string } | null> {
  let parent = parentSha;
  const commits: string[] = [];
  for (const member of entry.members) {
    const pull = LandingPullSchema.parse(await io.read(pullPath(member.pr)));
    if (
      pull.number !== member.pr ||
      pull.head.sha !== member.headSha ||
      !pull.merged ||
      pull.state !== "closed"
    )
      return null;
    const sha =
      pull.merge_commit_sha ?? (await io.mergeCommit(member.pr)) ?? null;
    if (sha === null) return null;
    const commit = landedCommit.parse(await io.read(commitPath(sha)));
    if (commit.sha !== sha || commit.parents[0]?.sha !== parent) return null;
    parent = commit.sha;
    commits.push(commit.sha);
  }
  if (entry.expectedTreeSha !== null) {
    const tip = landedCommit.parse(await io.read(commitPath(parent)));
    if (tip.tree.sha !== entry.expectedTreeSha) return null;
  }
  return { commits, tipSha: parent };
}

async function awaitNativeMerge(
  top: MergeTrainMember["members"][number],
  requestId: string,
  read: GitHubRead,
  sleep: (ms: number) => Promise<void>,
): Promise<
  | { status: "merged"; sha: string }
  | { status: "failed"; message: string }
  | { status: "unknown" }
> {
  for (let poll = 0; poll < 25; poll += 1) {
    const receipt = await nativeMergeResult(top, requestId, read);
    if (receipt.status === "merged") {
      return { status: "merged", sha: receipt.details.sha };
    }
    if (receipt.status === "failed") {
      return { status: "failed", message: receipt.message };
    }
    if (receipt.status === "unknown") return { status: "unknown" };
    await sleep(2000);
  }
  return { status: "unknown" };
}

async function landSingleEntry(
  entry: MergeTrainMember,
  parentSha: string,
  io: TrainLandIO,
  sleep: (ms: number) => Promise<void>,
): Promise<
  | {
      kind: "landed";
      commits: string[];
      tipSha: string;
      githubRequestId: string | null;
    }
  | { kind: "needs_action"; reason: string; githubRequestId: string | null }
  | { kind: "unknown"; reason: string; githubRequestId: string | null }
> {
  const top = entry.members.at(-1);
  if (top === undefined) {
    return {
      kind: "needs_action",
      reason: "Batch has no PR members",
      githubRequestId: null,
    };
  }
  const submitted = await submitNativeMerge(top, io.put, async () => {
    const readback = await readMemberMergedCommits(entry, parentSha, io);
    return readback === null
      ? { kind: "unknown", reason: "Could not verify merged commit chain" }
      : { kind: "merged", commits: readback.commits };
  });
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

/** Mode B2 lander: lands all verified train members sequentially via native
 * GitHub merge-async while holding the single-writer lock. */
export async function landTrain(
  work: MergeTrainWork,
  io: TrainLandIO,
): Promise<MergeTrainOutcome> {
  const main = await io.mainStatus();
  if (main.headSha !== work.baseSha) {
    return {
      kind: "stale-base",
      newBaseSha: main.headSha,
      reason: `Main moved to ${main.headSha.slice(0, 10)} before landing; re-assembling automatically.`,
    };
  }
  if (main.state !== "green") {
    return {
      kind: "pending",
      reason: `Main is ${main.state}. Holding Merge Train landing until main is green.`,
    };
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

  if (work.branchName !== null) {
    try {
      await deleteBranchRef(io, work.branchName);
    } catch {
      // Dedicated cleanup work retries asynchronously if needed.
    }
  }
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

type ReconcileStep =
  | { kind: "landed"; result: MergeTrainMemberLandResult; nextParent: string }
  | { kind: "done"; result: MergeTrainMemberLandResult }
  | { kind: "pending"; reason: string }
  | { kind: "unknown"; reason: string };

async function reconcileSingleEntry(
  entry: MergeTrainMember,
  parentSha: string,
  io: TrainLandIO,
): Promise<ReconcileStep> {
  const readback = await readMemberMergedCommits(entry, parentSha, io);
  if (readback !== null) {
    return {
      kind: "landed",
      nextParent: readback.tipSha,
      result: {
        batchId: entry.batchId,
        status: "landed",
        commits: readback.commits,
        githubRequestId: entry.githubRequestId,
      },
    };
  }
  const top = entry.members.at(-1);
  if (top !== undefined && entry.githubRequestId !== null) {
    const receipt = await nativeMergeResult(
      top,
      entry.githubRequestId,
      io.read,
    );
    if (receipt.status === "pending") {
      return {
        kind: "pending",
        reason: `GitHub is still processing merge-async for PR #${String(top.pr)}`,
      };
    }
    if (receipt.status === "failed") {
      return {
        kind: "done",
        result: {
          batchId: entry.batchId,
          status: "needs_action",
          commits: [],
          githubRequestId: entry.githubRequestId,
          reason: `GitHub rejected Merge Train landing (${receipt.message})`,
        },
      };
    }
  }
  for (const member of entry.members) {
    const pull = LandingPullSchema.parse(await io.read(pullPath(member.pr)));
    if (pull.merged || pull.state !== "open") {
      return {
        kind: "unknown",
        reason: `PR #${String(member.pr)} state cannot be reconciled cleanly against ${parentSha.slice(0, 10)}.`,
      };
    }
  }
  return {
    kind: "done",
    result: {
      batchId: entry.batchId,
      status: "aborted",
      commits: [],
      reason: "Returned to queue after train reconciliation",
    },
  };
}

export async function reconcileTrain(
  work: MergeTrainWork,
  io: TrainLandIO,
): Promise<MergeTrainOutcome> {
  const results: MergeTrainMemberLandResult[] = [];
  let parentSha = work.baseSha;
  const active = work.members.filter(
    (member) =>
      member.status === "included" ||
      member.status === "landed" ||
      member.status === "aborted",
  );
  for (const entry of active) {
    const step = await reconcileSingleEntry(entry, parentSha, io);
    if (step.kind === "pending") {
      return { kind: "pending", reason: step.reason };
    }
    if (step.kind === "unknown") {
      return { kind: "unknown", reason: step.reason, memberResults: results };
    }
    if (step.kind === "landed") parentSha = step.nextParent;
    results.push(step.result);
  }

  const landedCommits = results.flatMap((item) => item.commits);
  if (landedCommits.length > 0) {
    const mainSha = await io.main();
    if (parentSha !== mainSha && !(await linear(io.read, parentSha, mainSha))) {
      return {
        kind: "unknown",
        reason: "Reconciled train tip is not an ancestor of main.",
        memberResults: results,
      };
    }
  }
  return {
    kind: "landed",
    reason: `Reconciled ${String(results.filter((item) => item.status === "landed").length)} landed batch(es); awaiting main proof.`,
    memberResults: results,
  };
}
