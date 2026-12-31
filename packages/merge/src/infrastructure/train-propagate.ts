import type { MergeStatus } from "@shepherdjerred/ops-model/merge.ts";
import type {
  MergeTrainEviction,
  MergeTrainMember,
  MergeTrainOutcome,
  MergeTrainStatus,
} from "@shepherdjerred/ops-model/merge-train.ts";
import type { SQL } from "bun";
import { load } from "./read.ts";
import { splitForBisect } from "#src/domain/train-reassemble.ts";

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
  evicted: readonly MergeTrainEviction[],
  persistBatch: PersistBatchFn,
) {
  for (const item of evicted) {
    const { status: batch } = await load(sql, item.batchId);
    if (batch.terminal) continue;
    if (item.requeue === true) {
      const trainEligibleBaseSha =
        batch.trainEligibleBaseSha ?? batch.prepared?.baseSha;
      await persistBatch(
        sql,
        {
          ...batch,
          state: "queued",
          trainId: undefined,
          ...(trainEligibleBaseSha === undefined
            ? {}
            : { trainEligibleBaseSha }),
          prepared: null,
          reason: item.reason,
          affectedPr: undefined,
        },
        { actor: worker, event: "train-deferred" },
      );
      continue;
    }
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
  train: {
    id: string;
    outcome: Extract<MergeTrainOutcome, { kind: "landed" | "merged" }>;
  },
  persistBatch: PersistBatchFn,
) {
  const { outcome } = train;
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
  // The main proof repeats the landing's member results. A batch this train
  // already released may since have been cancelled, retried or joined another train.
  if (batch.trainId !== train.id) return;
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
    const children = splitForBisect(
      saved,
      activeBefore,
      outcome.isolateBatchId,
    );
    for (const child of children) {
      await createChild(
        sql,
        {
          baseSha: saved.baseSha,
          parentTrainId: saved.id,
          ...child,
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

async function propagateProgress(
  sql: SQL,
  {
    trainId,
    members,
  }: { trainId: string; members: readonly MergeTrainMember[] },
  outcome: Extract<MergeTrainOutcome, { kind: "pending" | "verified" }>,
  persistBatch: PersistBatchFn,
) {
  if (outcome.pipelineUrl === undefined) return;
  for (const member of members) {
    const { status: batch } = await load(sql, member.batchId);
    if (batch.terminal) continue;
    await persistBatch(
      sql,
      {
        ...batch,
        pipelineUrl: outcome.pipelineUrl,
        reason:
          outcome.kind === "verified"
            ? `Verified in Merge Train ${trainId}; awaiting main verification to land`
            : outcome.reason,
      },
      { actor: worker, event: "train-progress" },
    );
  }
}

async function propagateAssembled(
  sql: SQL,
  saved: MergeTrainStatus,
  outcome: Extract<MergeTrainOutcome, { kind: "assembled" }>,
  persistBatch: PersistBatchFn,
): Promise<void> {
  await propagateEvictions(sql, outcome.evicted, persistBatch);
  for (const item of outcome.included) {
    const { status: batch } = await load(sql, item.batchId);
    await persistBatch(
      sql,
      {
        ...batch,
        trainId: saved.id,
        reason: `Verifying in Merge Train ${saved.id} (${String(outcome.included.length)} batch(es))`,
      },
      { actor: worker, event: "train-verifying" },
    );
  }
}

export async function propagateTrainOutcome(
  sql: SQL,
  input: {
    saved: MergeTrainStatus;
    activeBefore: readonly MergeTrainMember[];
    outcome: MergeTrainOutcome;
    createChild: CreateChildTrainFn;
  },
  persistBatch: PersistBatchFn,
): Promise<void> {
  const { saved, activeBefore, outcome, createChild } = input;
  switch (outcome.kind) {
    case "assembled":
      await propagateAssembled(sql, saved, outcome, persistBatch);
      return;
    case "all-evicted":
    case "refill":
    case "eject":
      await propagateEvictions(sql, outcome.evicted, persistBatch);
      return;
    case "pending":
    case "verified":
      // Neither progress outcome changes which batches are on the train.
      await propagateProgress(
        sql,
        { trainId: saved.id, members: activeBefore },
        outcome,
        persistBatch,
      );
      return;
    case "ci-failed":
      await propagateCiFailed(
        sql,
        { saved, activeBefore, outcome, createChild },
        persistBatch,
      );
      return;
    case "landed":
    case "merged":
      for (const item of outcome.memberResults) {
        await applyLandedBatchUpdate(
          sql,
          item,
          { id: saved.id, outcome },
          persistBatch,
        );
      }
      return;
    case "stale-base":
    case "unknown":
    case "cleaned":
      return;
  }
}
