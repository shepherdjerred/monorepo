import type {
  MergeTrainMember,
  MergeTrainMemberLandResult,
  MergeTrainOutcome,
  MergeTrainWork,
} from "@shepherdjerred/ops-model/merge-train.ts";
import { z } from "zod";
import { SourceGitCommitSchema } from "#lib/ci/source-proof.ts";
import { nativeMergeResult } from "#lib/git-spice/merge-async.ts";
import { LandingPullSchema, pullPath } from "#lib/git-spice/merge-stack.ts";
import { commitPath, linear } from "./preflight.ts";
import type { TrainGitApi } from "./train-assemble.ts";

type TrainReconcileIO = Pick<TrainGitApi, "read" | "main"> & {
  mergeCommit: (pr: number) => Promise<string | null>;
};

const landedCommit = SourceGitCommitSchema.extend({
  parents: z.array(z.object({ sha: z.string() })).length(1),
});

export async function readMemberMergedCommits(
  entry: MergeTrainMember,
  parentSha: string,
  io: Pick<TrainReconcileIO, "read" | "mergeCommit">,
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

type ReconcileStep =
  | { kind: "landed"; result: MergeTrainMemberLandResult; nextParent: string }
  | { kind: "done"; result: MergeTrainMemberLandResult }
  | { kind: "pending"; reason: string }
  | { kind: "unknown"; reason: string };

async function reconcileSingleEntry(
  entry: MergeTrainMember,
  parentSha: string,
  io: TrainReconcileIO,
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
  io: TrainReconcileIO,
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
