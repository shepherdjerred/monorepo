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

/** An unreadable receipt proves nothing: GitHub may have expired it. */
async function readReceipt(
  top: MergeTrainMember["members"][number],
  id: string,
  read: TrainReconcileIO["read"],
) {
  try {
    return await nativeMergeResult(top, id, read);
  } catch {
    return { status: "unknown" as const };
  }
}

/** Read after the merged commits and the receipt, so a merge that completes in
 * between shows here as merged. The top PR comes first: once it is closed the
 * request can merge nothing, and the reads below it see the final state. */
async function readPullStates(
  entry: MergeTrainMember,
  read: TrainReconcileIO["read"],
) {
  let topClosed = false;
  let anyMerged = false;
  let notOpen: number | null = null;
  for (const [index, member] of entry.members.toReversed().entries()) {
    const pull = LandingPullSchema.parse(await read(pullPath(member.pr)));
    const open = pull.state === "open" && !pull.merged;
    if (index === 0) topClosed = pull.state === "closed" && !pull.merged;
    anyMerged ||= pull.merged;
    if (!open) notOpen = member.pr;
  }
  return { topClosed, anyMerged, notOpen };
}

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
  if (top === undefined) {
    return { kind: "unknown", reason: "Batch has no PR members" };
  }
  const id = entry.githubRequestId;
  const pr = `PR #${String(top.pr)}`;
  const receipt = id === null ? null : await readReceipt(top, id, io.read);
  if (receipt?.status === "pending") {
    return {
      kind: "pending",
      reason: `GitHub is still processing merge-async for ${pr}`,
    };
  }
  if (receipt?.status === "merged") {
    return {
      kind: "unknown",
      reason: `GitHub reports ${pr} as merged, but its commits do not match the train yet.`,
    };
  }
  const blocked = (reason: string): ReconcileStep => ({
    kind: "done",
    result: {
      batchId: entry.batchId,
      status: "needs_action",
      commits: [],
      githubRequestId: id,
      reason,
    },
  });
  const states = await readPullStates(entry, io.read);
  // GitHub cannot merge a closed PR, so closing it settles a lost request. A
  // new head is no such proof.
  if (states.topClosed && !states.anyMerged) {
    return blocked(
      `${pr} was closed before GitHub merged it. Reopen and resubmit it to land it.`,
    );
  }
  if (states.notOpen !== null) {
    return {
      kind: "unknown",
      reason: `PR #${String(states.notOpen)} state cannot be reconciled cleanly against ${parentSha.slice(0, 10)}.`,
    };
  }
  if (receipt?.status === "failed") {
    return blocked(`GitHub rejected Merge Train landing (${receipt.message})`);
  }
  // An open PR is no proof: GitHub may still complete a request it was sent.
  return {
    kind: "unknown",
    reason: `GitHub may still merge ${pr}: ${id === null ? "Hub has no request ID for it" : `the receipt for request ${id} is unreadable`}. Holding main until the outcome is proven. If it does not merge, close the PR to release main.`,
  };
}

export async function reconcileTrain(
  work: MergeTrainWork,
  io: TrainReconcileIO,
): Promise<MergeTrainOutcome> {
  const results: MergeTrainMemberLandResult[] = [];
  let parentSha = work.baseSha;
  // An aborted member without a tree was cancelled before assembly, so this
  // train never landed it. Its open PR must not hold main.
  const active = work.members.filter(
    (member) =>
      member.status === "included" ||
      member.status === "landed" ||
      (member.status === "aborted" && member.expectedTreeSha !== null),
  );
  for (const entry of active) {
    if (work.undispatched?.includes(entry.batchId) === true) {
      results.push({
        batchId: entry.batchId,
        status: "aborted",
        commits: [],
        reason:
          "Never sent to GitHub before the landing was lost; returned to the queue",
      });
      continue;
    }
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
