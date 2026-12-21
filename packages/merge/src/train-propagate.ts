import type { MergeStatus } from "@shepherdjerred/ops-model/merge.ts";
import type {
  MergeTrainMember,
  MergeTrainOutcome,
  MergeTrainStatus,
} from "@shepherdjerred/ops-model/merge-train.ts";
import type { SQL } from "bun";
import { load } from "./read.ts";
import { includedTrainMembers, splitForBisect } from "./train-scheduler.ts";

const worker = "merge-worker";

export type PersistBatchFn = (
  sql: SQL,
  change: MergeStatus,
  transition: {
    actor: string;
    event: string;
    claimed?: "prepare" | "dispatch" | "reconcile";
    delaySeconds?: number;
  },
) => Promise<MergeStatus>;

export type CreateChildTrainFn = (
  sql: SQL,
  params: {
    baseSha: string;
    members: readonly MergeTrainMember[];
    parentTrainId: string | null;
    reason: string;
  },
  persistBatch: PersistBatchFn,
) => Promise<MergeTrainStatus>;

export async function propagateEvictions(
  sql: SQL,
  evicted: readonly {
    batchId: string;
    pr?: number | undefined;
    reason: string;
  }[],
  persistBatch: PersistBatchFn,
) {
  for (const item of evicted) {
    const { status: batch } = await load(sql, item.batchId);
    if (batch.terminal) continue;
    await persistBatch(
      sql,
      {
        ...batch,
        state: "needs-action",
        trainId: undefined,
        trainEligibleBaseSha: undefined,
        prepared: null,
        reason: item.reason,
        affectedPr: item.pr ?? batch.members[0]?.pr,
      },
      { actor: worker, event: "train-evicted" },
    );
  }
}

export async function applyLandedBatchUpdate(
  sql: SQL,
  item: Extract<
    MergeTrainOutcome,
    { kind: "landed" | "merged" }
  >["memberResults"][number],
  outcome: Extract<MergeTrainOutcome, { kind: "landed" | "merged" }>,
  persistBatch: PersistBatchFn,
) {
  const { status: batch } = await load(sql, item.batchId);
  if (batch.terminal && outcome.kind === "landed") return;
  if (item.status === "landed") {
    await persistBatch(
      sql,
      {
        ...batch,
        state: outcome.kind,
        commits: item.commits,
        reason: outcome.kind === "landed" ? outcome.reason : null,
        ...(item.githubRequestId === undefined
          ? {}
          : { githubRequestId: item.githubRequestId }),
        ...(outcome.mainPipeline === undefined
          ? {}
          : { mainPipeline: outcome.mainPipeline }),
      },
      { actor: worker, event: "train-" + outcome.kind },
    );
    return;
  }
  const blocked = item.status === "needs_action";
  await persistBatch(
    sql,
    {
      ...batch,
      state: blocked ? "needs-action" : "queued",
      trainId: undefined,
      trainEligibleBaseSha: blocked ? undefined : batch.trainEligibleBaseSha,
      prepared: null,
      reason:
        item.reason ??
        (blocked
          ? "Merge train landing rejected this PR"
          : "Deferred to next Merge Train after partial land"),
      ...(blocked ? { affectedPr: batch.members[0]?.pr } : {}),
    },
    { actor: worker, event: blocked ? "train-land-rejected" : "train-requeue" },
  );
}

export async function propagateCiFailed(
  sql: SQL,
  params: {
    saved: MergeTrainStatus;
    activeBefore: readonly MergeTrainMember[];
    outcome: Extract<MergeTrainOutcome, { kind: "ci-failed" }>;
    createChild: CreateChildTrainFn;
  },
  persistBatch: PersistBatchFn,
) {
  const { saved, activeBefore, outcome, createChild } = params;
  if (activeBefore.length > 1) {
    const [left, right] = splitForBisect(activeBefore);
    for (const [label, slice] of [
      ["left", left],
      ["right", right],
    ] as const) {
      await createChild(
        sql,
        {
          baseSha: saved.baseSha,
          members: slice,
          parentTrainId: saved.id,
          reason: `Bisected ${label} half of ${saved.id}`,
        },
        persistBatch,
      );
    }
    return;
  }
  const guilty = activeBefore[0];
  if (guilty === undefined) return;
  const { status: batch } = await load(sql, guilty.batchId);
  await persistBatch(
    sql,
    {
      ...batch,
      state: "needs-action",
      trainId: undefined,
      trainEligibleBaseSha: undefined,
      prepared: null,
      reason: outcome.reason,
      affectedPr: batch.members[0]?.pr,
      ...(outcome.pipelineUrl === undefined
        ? {}
        : { pipelineUrl: outcome.pipelineUrl }),
    },
    { actor: worker, event: "train-ci-failed" },
  );
}

export async function propagateProgress(
  sql: SQL,
  saved: MergeTrainStatus,
  outcome: Extract<MergeTrainOutcome, { kind: "pending" | "verified" }>,
  persistBatch: PersistBatchFn,
) {
  if (outcome.pipelineUrl === undefined) return;
  for (const member of includedTrainMembers(saved)) {
    const { status: batch } = await load(sql, member.batchId);
    if (batch.terminal) continue;
    await persistBatch(
      sql,
      {
        ...batch,
        pipelineUrl: outcome.pipelineUrl,
        reason:
          outcome.kind === "verified"
            ? `Verified in Merge Train ${saved.id}; awaiting main green to land`
            : outcome.reason,
      },
      { actor: worker, event: "train-progress" },
    );
  }
}
