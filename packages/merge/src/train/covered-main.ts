import type {
  MergeMainCoverageRequest,
  MergeMainCoverageTarget,
  MergeStatus,
  MergeTrainMainCoverageRequest,
} from "@shepherdjerred/ops-model/merge.ts";
import {
  MergeTrainStatusSchema,
  type MergeTrainStatus,
} from "@shepherdjerred/ops-model/merge-train.ts";
import type { SQL } from "bun";
import { z } from "zod";
import { persistBatch } from "#src/batch-ops.ts";
import { fromRow, load } from "#src/read.ts";
import { markCoveredByLaterMain, MergeError } from "#src/scheduler.ts";
import type { PersistBatchFn } from "#src/train-propagate.ts";

const STALE_MAIN_PROOF_LIMIT = 5;

const WORKER = "merge-worker";

/** Transitions a merged train whose exact main push failed to
 * `covered-by-later-main` once a later green main push covers its commits,
 * preserving the original failure evidence for auditability. */
function markTrainCoveredByLaterMain(
  status: MergeTrainStatus,
  coveredBy: MergeMainCoverageTarget,
): MergeTrainStatus {
  const hasLandedCommits = status.members.some(
    (member) => member.status === "landed" && member.landedCommits.length > 0,
  );
  if (
    !hasLandedCommits ||
    status.state !== "merged" ||
    status.mainPipeline?.status !== "failed"
  ) {
    throw new MergeError(
      "Only a merged train with a failed main pipeline can be marked covered",
    );
  }
  const original = status.mainPipeline;
  const reason =
    `Covered by later green main pipeline #${String(coveredBy.id)} (was: ${original.reason})`.slice(
      0,
      2000,
    );
  return {
    ...status,
    mainPipeline: {
      ...original,
      status: "covered-by-later-main",
      reason,
      coveredBy,
    },
  };
}

async function listStaleBatchMainProofs(
  sql: SQL,
  limit = STALE_MAIN_PROOF_LIMIT,
): Promise<MergeStatus[]> {
  const rows = await sql<unknown[]>`
    SELECT *, NULL::integer AS position FROM merge_batches
    WHERE state = 'merged'
      AND (snapshot->>'needsAction')::boolean IS TRUE
      AND snapshot->'mainPipeline'->>'status' = 'failed'
      AND jsonb_array_length(snapshot->'commits') > 0
    ORDER BY (snapshot->'mainPipeline'->>'id')::bigint ASC NULLS LAST, id ASC
    LIMIT ${limit}`;
  return rows.map((row) => fromRow(row).status);
}

async function markBatchCovered(
  sql: SQL,
  input: MergeMainCoverageRequest,
): Promise<MergeStatus> {
  const { status } = await load(sql, input.id);
  if (
    status.state === "merged" &&
    status.mainPipeline?.status === "covered-by-later-main"
  ) {
    return status;
  }
  return persistBatch(sql, markCoveredByLaterMain(status, input.coveredBy), {
    actor: WORKER,
    event: "covered-by-later-main",
  });
}

async function listStaleTrainMainProofs(
  sql: SQL,
  limit = STALE_MAIN_PROOF_LIMIT,
): Promise<MergeTrainStatus[]> {
  const rows = await sql<unknown[]>`
    SELECT snapshot FROM merge_trains
    WHERE state = 'merged'
      AND (snapshot->>'needsAction')::boolean IS TRUE
      AND snapshot->'mainPipeline'->>'status' = 'failed'
    ORDER BY (snapshot->'mainPipeline'->>'id')::bigint ASC NULLS LAST, id ASC
    LIMIT ${limit}`;
  return rows.map(
    (row) => z.object({ snapshot: MergeTrainStatusSchema }).parse(row).snapshot,
  );
}

async function markTrainCovered(
  sql: SQL,
  input: MergeTrainMainCoverageRequest,
  deps: {
    loadTrain: (sql: SQL, id: string) => Promise<{ status: MergeTrainStatus }>;
    persistTrain: (
      sql: SQL,
      change: MergeTrainStatus,
      options: { actor: string; event: string; keepAvailableAt: boolean },
    ) => Promise<MergeTrainStatus>;
    persistBatch: PersistBatchFn;
  },
): Promise<MergeTrainStatus> {
  const { status } = await deps.loadTrain(sql, input.id);
  if (
    status.state === "merged" &&
    status.mainPipeline?.status === "covered-by-later-main"
  ) {
    return status;
  }
  const saved = await deps.persistTrain(
    sql,
    markTrainCoveredByLaterMain(status, input.coveredBy),
    {
      actor: WORKER,
      event: "covered-by-later-main",
      keepAvailableAt: true,
    },
  );
  for (const member of saved.members) {
    if (member.status !== "landed" || member.landedCommits.length === 0)
      continue;
    const { status: batch } = await load(sql, member.batchId);
    if (
      batch.state !== "merged" ||
      batch.mainPipeline?.status !== "failed" ||
      batch.commits.length === 0
    ) {
      continue;
    }
    await deps.persistBatch(
      sql,
      markCoveredByLaterMain(batch, input.coveredBy),
      {
        actor: WORKER,
        event: "covered-by-later-main",
      },
    );
  }
  return saved;
}

export const coveredMain = {
  markTrainCoveredByLaterMain,
  listStaleBatchMainProofs,
  markBatchCovered,
  listStaleTrainMainProofs,
  markTrainCovered,
} as const;
