import {
  formatTrainCommitMessage,
  trainBranchName,
  trainStagingBranchName,
  type MergeTrainEviction,
  type MergeTrainMember,
  type MergeTrainOutcome,
  type MergeTrainWork,
} from "@shepherdjerred/ops-model/merge-train.ts";
import { z } from "zod";
import { REPOSITORY } from "#lib/ci/github.ts";
import { sanitizeText } from "#lib/ci/redaction.ts";
import { LandingPullSchema, pullPath } from "#lib/git-spice/merge-stack.ts";
import { commitPath } from "./preflight.ts";

const root = `/repos/${REPOSITORY}`;
const sha = z.string().regex(/^[a-f0-9]{40}$/u);
const MergeResponseSchema = z.object({
  sha,
  commit: z.object({ tree: z.object({ sha }) }),
});
const CreatedCommitSchema = z.object({ sha });
const CommitTreeSchema = z.object({ sha, tree: z.object({ sha }) });

export type TrainGitApi = {
  main: () => Promise<string>;
  read: (path: string) => Promise<unknown>;
  send: (
    path: string,
    init: { method: "POST" | "PATCH" | "DELETE"; body?: string },
  ) => Promise<Response>;
};

async function upsertBranchRef(
  api: TrainGitApi,
  branch: string,
  targetSha: string,
): Promise<void> {
  const create = await api.send(`${root}/git/refs`, {
    method: "POST",
    body: JSON.stringify({ ref: `refs/heads/${branch}`, sha: targetSha }),
  });
  if (create.status === 201) return;
  if (create.status !== 422) {
    throw new Error(
      `Failed creating ref ${branch} (HTTP ${String(create.status)})`,
    );
  }
  await updateBranchRef(api, branch, targetSha);
}

async function updateBranchRef(
  api: TrainGitApi,
  branch: string,
  targetSha: string,
): Promise<void> {
  const update = await api.send(`${root}/git/refs/heads/${branch}`, {
    method: "PATCH",
    body: JSON.stringify({ sha: targetSha, force: true }),
  });
  if (!update.ok) {
    throw new Error(
      `Failed updating ref ${branch} (HTTP ${String(update.status)})`,
    );
  }
  const ref = z
    .object({ object: z.object({ sha }) })
    .parse(await update.json());
  if (ref.object.sha !== targetSha)
    throw new Error(`Unexpected tip after updating ref ${branch}`);
}

export async function deleteBranchRef(
  api: Pick<TrainGitApi, "send">,
  branch: string,
): Promise<void> {
  const response = await api.send(`${root}/git/refs/heads/${branch}`, {
    method: "DELETE",
  });
  if (
    response.status === 204 ||
    response.status === 404 ||
    response.status === 422
  )
    return;
  throw new Error(
    `Failed deleting ref ${branch} (HTTP ${String(response.status)})`,
  );
}

async function validateMemberHeads(
  api: TrainGitApi,
  entry: MergeTrainMember,
): Promise<{ ok: true } | { ok: false; eviction: MergeTrainEviction }> {
  for (const member of entry.members) {
    const pull = LandingPullSchema.parse(await api.read(pullPath(member.pr)));
    if (
      pull.state !== "open" ||
      pull.merged ||
      pull.head.sha !== member.headSha
    ) {
      return {
        ok: false,
        eviction: {
          batchId: entry.batchId,
          pr: member.pr,
          reason: `PR #${String(member.pr)} changed state or head before Merge Train assembly. Resubmit with the current head.`,
        },
      };
    }
    if (pull.draft === true) {
      return {
        ok: false,
        eviction: {
          batchId: entry.batchId,
          pr: member.pr,
          reason: `PR #${String(member.pr)} is a draft again. Mark it ready, then retry.`,
        },
      };
    }
  }
  return { ok: true };
}

type Stage = {
  stagingBranch: string;
  entry: MergeTrainMember;
  previousSha: string;
  baseSha: string;
  trainId: string;
};

type Staged = { ok: true; tipSha: string; treeSha: string };
type StageFailure = {
  ok: false;
  status: number;
  pr: number;
  detail: string;
  tipSha: string;
};

async function stageBatch(
  api: TrainGitApi,
  { stagingBranch, entry }: Stage,
  start: string,
): Promise<Staged | StageFailure> {
  let tipSha = start;
  let treeSha: string | undefined;
  for (const member of entry.members) {
    const response = await api.send(`${root}/merges`, {
      method: "POST",
      body: JSON.stringify({
        base: stagingBranch,
        head: member.headSha,
        commit_message: `merge-train: stage PR #${String(member.pr)}`,
      }),
    });
    if (response.status === 201) {
      const merged = MergeResponseSchema.parse(await response.json());
      tipSha = merged.sha;
      treeSha = merged.commit.tree.sha;
      continue;
    }
    if (response.status === 204) continue;
    const detail =
      response.status === 409
        ? ""
        : sanitizeText(await response.text().catch(() => "")).slice(0, 200);
    return {
      ok: false,
      pr: member.pr,
      status: response.status,
      detail,
      tipSha,
    };
  }
  if (treeSha === undefined) {
    const current = CommitTreeSchema.parse(await api.read(commitPath(tipSha)));
    treeSha = current.tree.sha;
  }
  return { ok: true, tipSha, treeSha };
}

/** Only a conflict on the isolated, pinned stack can send an owner back to repair it. */
async function classifyConflict(
  api: TrainGitApi,
  stage: Stage,
  conflict: StageFailure,
): Promise<MergeTrainEviction> {
  const { entry, stagingBranch, previousSha, baseSha, trainId } = stage;
  const batchId = entry.batchId;
  let isolated: Staged | StageFailure = conflict;
  // Reuse the disposable staging ref. Never publish this probe as a CI branch.
  // A partial stack must restart at its first PR, even if a later PR failed.
  if (previousSha !== baseSha) {
    await updateBranchRef(api, stagingBranch, baseSha);
    isolated = await stageBatch(api, stage, baseSha);
  }
  const heads = await validateMemberHeads(api, entry);
  if (!heads.ok) return heads.eviction;
  const deferred = { batchId, pr: conflict.pr, requeue: true };
  if ((await api.main()) !== baseSha) {
    return {
      ...deferred,
      reason: `Deferred to next Merge Train: main moved while checking a conflict in ${trainId}.`,
    };
  }
  if (isolated.ok) {
    return {
      ...deferred,
      reason: `Deferred to next Merge Train: PR #${String(conflict.pr)} conflicted with an earlier PR in ${trainId} (batch merges alone on ${baseSha.slice(0, 10)}).`,
    };
  }
  if (isolated.status !== 409) {
    return {
      ...deferred,
      reason: `Deferred to next Merge Train: GitHub could not recheck PR #${String(isolated.pr)} on ${baseSha.slice(0, 10)} (HTTP ${String(isolated.status)}).`,
    };
  }
  return {
    batchId,
    pr: isolated.pr,
    reason: `PR #${String(isolated.pr)} has a merge conflict against main at ${baseSha.slice(0, 10)}. Rebase onto main and resolve conflicts.`,
  };
}

async function mergeEntryOntoStaging(
  api: TrainGitApi,
  stage: Stage,
): Promise<Staged | { ok: false; eviction: MergeTrainEviction }> {
  const { previousSha, stagingBranch, entry } = stage;
  const result = await stageBatch(api, stage, previousSha);
  if (result.ok) return result;
  const probed = result.status === 409 && previousSha !== stage.baseSha;
  try {
    if (result.status === 409) {
      return {
        ok: false,
        eviction: await classifyConflict(api, stage, result),
      };
    }
    return {
      ok: false,
      eviction: {
        batchId: entry.batchId,
        pr: result.pr,
        reason: `GitHub could not stage PR #${String(result.pr)} (HTTP ${String(result.status)})${result.detail === "" ? "" : `: ${result.detail}`}.`,
      },
    };
  } finally {
    // Do not stage the next batch on a probe or on part of a rejected stack.
    if (probed || result.tipSha !== previousSha) {
      await updateBranchRef(api, stagingBranch, previousSha);
    }
  }
}

/** Assemble a linear Merge Train commit purely via GitHub REST APIs (no local
 * git checkout). Conflicting batches are evicted individually without stalling
 * clean train members. */
export async function assembleTrain(
  work: MergeTrainWork,
  api: TrainGitApi,
): Promise<MergeTrainOutcome> {
  const baseSha = await api.main();
  const stagingBranch = trainStagingBranchName(work.id, work.attempt);
  const branchName = trainBranchName(work.id, work.attempt);
  await upsertBranchRef(api, stagingBranch, baseSha);

  const included: { batchId: string; expectedTreeSha: string }[] = [];
  const flatMembers: { pr: number; headSha: string }[] = [];
  const evicted: MergeTrainEviction[] = [];
  let stagingTip = baseSha;
  let finalTreeSha: string | null = null;

  try {
    for (const entry of work.members) {
      if (entry.status !== "included") continue;
      const headCheck = await validateMemberHeads(api, entry);
      if (!headCheck.ok) {
        evicted.push(headCheck.eviction);
        continue;
      }
      const merged = await mergeEntryOntoStaging(api, {
        stagingBranch,
        entry,
        previousSha: stagingTip,
        trainId: work.id,
        baseSha,
      });
      if (!merged.ok) {
        evicted.push(merged.eviction);
        continue;
      }
      stagingTip = merged.tipSha;
      finalTreeSha = merged.treeSha;
      included.push({
        batchId: entry.batchId,
        expectedTreeSha: merged.treeSha,
      });
      flatMembers.push(...entry.members);
    }

    if (finalTreeSha === null || included.length === 0) {
      return {
        kind: "all-evicted",
        evicted,
        reason: `All ${String(evicted.length)} batch(es) conflicted or changed during Merge Train ${work.id} assembly.`,
      };
    }

    // Only staging refs exist so far. Hub releases the named batches and
    // fills the holes atomically. The next claim rebuilds every tree on main.
    if (work.refillEnabled === true && evicted.length > 0) {
      return { kind: "refill", baseSha, evicted };
    }

    const message = formatTrainCommitMessage({
      id: work.id,
      attempt: work.attempt,
      baseSha,
      members: flatMembers,
    });
    const createdResponse = await api.send(`${root}/git/commits`, {
      method: "POST",
      body: JSON.stringify({
        message,
        tree: finalTreeSha,
        parents: [baseSha],
      }),
    });
    if (!createdResponse.ok) {
      throw new Error(
        `Failed creating train commit (HTTP ${String(createdResponse.status)})`,
      );
    }
    const created = CreatedCommitSchema.parse(await createdResponse.json());
    await upsertBranchRef(api, branchName, created.sha);
    return {
      kind: "assembled",
      baseSha,
      branchName,
      trainSha: created.sha,
      included,
      evicted,
    };
  } finally {
    try {
      await deleteBranchRef(api, stagingBranch);
    } catch {
      // Best-effort staging cleanup; never fail assembly on delete error.
    }
  }
}

export async function cleanupTrain(
  work: MergeTrainWork,
  api: Pick<TrainGitApi, "send">,
): Promise<MergeTrainOutcome> {
  if (work.branchName !== null) {
    await deleteBranchRef(api, work.branchName);
  }
  return { kind: "cleaned" };
}
