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
  const update = await api.send(`${root}/git/refs/heads/${branch}`, {
    method: "PATCH",
    body: JSON.stringify({ sha: targetSha, force: true }),
  });
  if (!update.ok) {
    throw new Error(
      `Failed updating ref ${branch} (HTTP ${String(update.status)})`,
    );
  }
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
): Promise<MergeTrainEviction | null> {
  for (const member of entry.members) {
    const pull = LandingPullSchema.parse(await api.read(pullPath(member.pr)));
    if (
      pull.state !== "open" ||
      pull.merged ||
      pull.head.sha !== member.headSha
    ) {
      return {
        batchId: entry.batchId,
        pr: member.pr,
        reason: `PR #${String(member.pr)} changed state or head before Merge Train assembly. Resubmit with the current head.`,
      };
    }
  }
  return null;
}

async function mergeEntryOntoStaging(
  api: TrainGitApi,
  stagingBranch: string,
  entry: MergeTrainMember,
  previousSha: string,
): Promise<
  | { ok: true; tipSha: string; treeSha: string }
  | { ok: false; eviction: MergeTrainEviction }
> {
  let tipSha = previousSha;
  let treeSha: string | null = null;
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
    if (response.status === 204) {
      const current = CommitTreeSchema.parse(
        await api.read(commitPath(tipSha)),
      );
      treeSha = current.tree.sha;
      continue;
    }
    if (response.status === 409) {
      if (tipSha !== previousSha) {
        await upsertBranchRef(api, stagingBranch, previousSha);
      }
      return {
        ok: false,
        eviction: {
          batchId: entry.batchId,
          pr: member.pr,
          reason: `PR #${String(member.pr)} has a merge conflict against main or earlier Merge Train PRs. Rebase onto main and resolve conflicts.`,
        },
      };
    }
    const body = sanitizeText(await response.text().catch(() => "")).slice(
      0,
      200,
    );
    if (tipSha !== previousSha) {
      await upsertBranchRef(api, stagingBranch, previousSha);
    }
    return {
      ok: false,
      eviction: {
        batchId: entry.batchId,
        pr: member.pr,
        reason: `GitHub could not stage PR #${String(member.pr)} (HTTP ${String(response.status)})${body === "" ? "" : `: ${body}`}.`,
      },
    };
  }
  if (treeSha === null) {
    const current = CommitTreeSchema.parse(await api.read(commitPath(tipSha)));
    treeSha = current.tree.sha;
  }
  return { ok: true, tipSha, treeSha };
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
      const invalid = await validateMemberHeads(api, entry);
      if (invalid !== null) {
        evicted.push(invalid);
        continue;
      }
      const merged = await mergeEntryOntoStaging(
        api,
        stagingBranch,
        entry,
        stagingTip,
      );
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
