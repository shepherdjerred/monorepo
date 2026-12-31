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
import { persistBatch } from "#src/infrastructure/batch-ops.ts";
import { fromRow, load } from "#src/infrastructure/read.ts";
import { markCoveredByLaterMain, MergeError } from "#src/domain/scheduler.ts";
import type { PersistBatchFn } from "#src/infrastructure/train-propagate.ts";

const STALE_MAIN_PROOF_LIMIT = 5;

const WORKER = "merge-worker";

type StaleMainCursor = {
  readonly pipelineId: string | null;
  readonly rowId: string;
};

type StaleMainCursorKind = "batch" | "train";

const StaleMainCursorRowSchema = z.object({
  pipeline_id: z.string().regex(/^\d+$/u).nullable(),
  row_id: z.string(),
});

async function readStaleCursor(
  sql: SQL,
  kind: StaleMainCursorKind,
): Promise<StaleMainCursor | undefined> {
  const [row] = await sql<unknown[]>`
    SELECT pipeline_id::text AS pipeline_id, row_id
    FROM merge_stale_main_cursors
    WHERE kind = ${kind}`;
  if (row === undefined) return undefined;
  const parsed = StaleMainCursorRowSchema.parse(row);
  return { pipelineId: parsed.pipeline_id, rowId: parsed.row_id };
}

async function writeStaleCursor(
  sql: SQL,
  kind: StaleMainCursorKind,
  cursor: StaleMainCursor | undefined,
): Promise<void> {
  if (cursor === undefined) {
    await sql`DELETE FROM merge_stale_main_cursors WHERE kind = ${kind}`;
    return;
  }
  await sql`
    INSERT INTO merge_stale_main_cursors(kind, pipeline_id, row_id)
    VALUES (${kind}, ${cursor.pipelineId}::bigint, ${cursor.rowId})
    ON CONFLICT(kind) DO UPDATE SET
      pipeline_id = excluded.pipeline_id,
      row_id = excluded.row_id`;
}

async function nextStaleMainProofPage<
  T extends {
    readonly id: string;
    readonly mainPipeline?: { readonly id?: number | undefined } | undefined;
  },
>(
  sql: SQL,
  kind: StaleMainCursorKind,
  limit: number,
  query: (
    cursor: StaleMainCursor | undefined,
    fetchLimit: number,
  ) => Promise<T[]>,
): Promise<T[]> {
  if (limit <= 0) return [];
  const existing = await readStaleCursor(sql, kind);
  let rows = await query(existing, limit + 1);
  if (existing !== undefined && rows.length === 0) {
    rows = await query(undefined, limit + 1);
  }
  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const last = page.at(-1);
  const nextCursor =
    hasMore && last !== undefined
      ? {
          pipelineId:
            last.mainPipeline?.id === undefined
              ? null
              : String(last.mainPipeline.id),
          rowId: last.id,
        }
      : undefined;
  if (nextCursor !== undefined || existing !== undefined) {
    await writeStaleCursor(sql, kind, nextCursor);
  }
  return page;
}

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
  return nextStaleMainProofPage(
    sql,
    "batch",
    limit,
    async (cursor, fetchLimit) => {
      const cursorRowId = cursor?.rowId ?? null;
      const cursorPipelineId = cursor?.pipelineId ?? null;
      const rows = await sql<unknown[]>`
      SELECT *, NULL::integer AS position FROM merge_batches
      WHERE state = 'merged'
        AND (snapshot->>'needsAction')::boolean IS TRUE
        AND snapshot->'mainPipeline'->>'status' = 'failed'
        AND jsonb_array_length(snapshot->'commits') > 0
        AND (
          ${cursorRowId}::text IS NULL
          OR (
            (snapshot->'mainPipeline'->>'id') IS NULL,
            COALESCE((snapshot->'mainPipeline'->>'id')::bigint, 0),
            id
          ) > (
            ${cursorPipelineId}::bigint IS NULL,
            COALESCE(${cursorPipelineId}::bigint, 0),
            ${cursorRowId}::text
          )
        )
      ORDER BY (snapshot->'mainPipeline'->>'id')::bigint ASC NULLS LAST, id ASC
      LIMIT ${fetchLimit}`;
      return rows.map((row) => fromRow(row).status);
    },
  );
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
  return nextStaleMainProofPage(
    sql,
    "train",
    limit,
    async (cursor, fetchLimit) => {
      const cursorRowId = cursor?.rowId ?? null;
      const cursorPipelineId = cursor?.pipelineId ?? null;
      const rows = await sql<unknown[]>`
      SELECT snapshot FROM merge_trains
      WHERE state = 'merged'
        AND (snapshot->>'needsAction')::boolean IS TRUE
        AND snapshot->'mainPipeline'->>'status' = 'failed'
        AND (
          ${cursorRowId}::text IS NULL
          OR (
            (snapshot->'mainPipeline'->>'id') IS NULL,
            COALESCE((snapshot->'mainPipeline'->>'id')::bigint, 0),
            id
          ) > (
            ${cursorPipelineId}::bigint IS NULL,
            COALESCE(${cursorPipelineId}::bigint, 0),
            ${cursorRowId}::text
          )
        )
      ORDER BY (snapshot->'mainPipeline'->>'id')::bigint ASC NULLS LAST, id ASC
      LIMIT ${fetchLimit}`;
      return rows.map(
        (row) =>
          z.object({ snapshot: MergeTrainStatusSchema }).parse(row).snapshot,
      );
    },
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
