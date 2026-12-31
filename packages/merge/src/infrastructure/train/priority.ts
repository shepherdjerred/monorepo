import { isDeepStrictEqual } from "node:util";
import {
  MergePriorityReceiptSchema,
  type MergePriorityRequest,
  type MergeStatus,
} from "@shepherdjerred/ops-model/merge.ts";
import type { MergeTrainConfig } from "@shepherdjerred/ops-model/merge-train.ts";
import type { SQL } from "bun";
import { z } from "zod";
import { fromRow, load } from "#src/infrastructure/read.ts";
import { MergeError } from "#src/domain/scheduler.ts";

/** Called under the same queue lock as prepare, coalesce, retry and cancel.
 * Do not rewrite the batch, its age, claim, evidence or availability. */
export async function grantPriority(
  sql: SQL,
  id: string,
  input: MergePriorityRequest,
  config: MergeTrainConfig,
) {
  const { status, claimed } = await load(sql, id);
  if (!config.enabled || !config.trainFirst)
    throw new MergeError("Priority requires train-first admission");
  if (
    status.attempt !== input.expectedAttempt ||
    !isDeepStrictEqual(status.members, input.members)
  )
    throw new MergeError("Batch attempt or ordered heads changed");
  if (
    claimed !== null ||
    status.incidentId !== undefined ||
    status.trainId !== undefined ||
    !(
      status.state === "ready" ||
      (status.state === "queued" && status.trainEligibleBaseSha !== undefined)
    )
  )
    throw new MergeError(
      "Only an eligible unassigned routine batch can receive priority",
    );
  if (status.members.length > Math.floor(config.maxPrsPerTrain / 2))
    throw new MergeError(
      "The whole stack must fit within half the train PR limit",
    );

  const rows = await sql<unknown[]>`
    INSERT INTO merge_admission_priority
      (batch_id, attempt, batch_revision, request_id, requested_at, expires_at)
    SELECT ${id}, ${status.attempt}, ${status.revision}, ${input.requestId},
           t, t + interval '3 hours' FROM (SELECT clock_timestamp() AS t) stamp
    ON CONFLICT (batch_id, attempt) DO NOTHING RETURNING batch_id`;
  if (rows.length === 0)
    throw new MergeError("Priority was already requested for this attempt");
  return status;
}

export async function readPriority(sql: SQL, requestId: string) {
  const [row] = await sql<unknown[]>`
    SELECT batch_id AS id, attempt, requested_at AS "requestedAt", expires_at AS "expiresAt"
    FROM merge_admission_priority WHERE request_id = ${requestId}`;
  const time = z.date().transform((date) => date.toISOString());
  const receipt = z
    .object({ requestedAt: time, expiresAt: time })
    .loose()
    .parse(row);
  return MergePriorityReceiptSchema.parse({ ...receipt, requestId });
}

/** Keep any viable FIFO prefix. Only look past a non-fitting stack when a
 * second full window is waiting and the spare would otherwise stay idle. */
function initialSpareCandidates(
  waiting: readonly MergeStatus[],
  batchLimit: number,
  prLimit: number,
) {
  const selected: MergeStatus[] = [];
  let prs = 0;
  const skipped: string[] = [];
  for (const batch of waiting) {
    if (prs + batch.members.length > prLimit) {
      if (prs >= 2 || waiting.length < 2 * batchLimit) break;
      skipped.push(batch.id);
      continue;
    }
    selected.push(batch);
    prs += batch.members.length;
    if (selected.length === batchLimit || (skipped.length > 0 && prs >= 2))
      break;
  }
  return { eligible: selected, skipped, promoted: [] };
}

/** Only regular admission can use operator priority. A request cannot follow
 * a requeue, an attempt change, a reordered stack, or any changed head. */
export async function admissionOrder(
  sql: SQL,
  limits: {
    batchLimit: number;
    prLimit: number;
    spare: "initial" | "split" | undefined;
    trainFirst: boolean;
  },
) {
  const { batchLimit, prLimit, spare, trainFirst } = limits;
  const freshOnly = spare !== undefined;
  const rows = await sql<unknown[]>`
    WITH waiting AS (
      SELECT * FROM merge_queue
      WHERE incident IS NULL AND claimed IS NULL
        AND snapshot->>'trainId' IS NULL
        AND (NOT ${freshOnly}::boolean OR NOT EXISTS (
          SELECT 1 FROM merge_train_members WHERE batch_id = merge_queue.id
        ))
        AND (state = 'ready' OR (state = 'queued' AND snapshot->>'trainEligibleBaseSha' IS NOT NULL))
    ), preferred AS (
      SELECT q.id, p.requested_at,
        sum(jsonb_array_length(q.snapshot->'members')) OVER (ORDER BY p.requested_at, q.position) AS prs
      FROM merge_admission_priority p
      JOIN merge_requests r USING (request_id)
      JOIN waiting q ON q.id = p.batch_id
        AND (q.snapshot->>'attempt')::int = p.attempt
        AND q.snapshot->'members' = r.payload#>'{input,members}'
      WHERE ${trainFirst && !freshOnly}::boolean
        AND p.expires_at > statement_timestamp()
        AND NOT EXISTS (
          SELECT 1 FROM merge_events e WHERE e.batch_id = q.id
          AND e.revision > p.batch_revision AND e.event = 'train-assign'
        )
      ORDER BY p.requested_at, q.position
      LIMIT ${Math.min(4, Math.floor(batchLimit / 2))}
    )
    SELECT q.*, p.id IS NOT NULL AS promoted FROM waiting q
    -- A large FIFO head must still fit even under continuous priority demand.
    LEFT JOIN preferred p ON p.id = q.id AND p.prs <= LEAST(
      ${Math.floor(prLimit / 2)},
      ${prLimit}::int - (SELECT jsonb_array_length(snapshot->'members')
                        FROM waiting ORDER BY position LIMIT 1)
    )
    ORDER BY p.requested_at NULLS LAST, q.position
    LIMIT ${spare === "initial" ? 2 * batchLimit : batchLimit}`;
  const eligible = rows.map((row) => fromRow(row).status);
  if (spare === "initial")
    return initialSpareCandidates(eligible, batchLimit, prLimit);
  const promotion = z.object({ promoted: z.boolean() });
  const promoted = eligible.filter((_, i) => promotion.parse(rows[i]).promoted);
  return { eligible, promoted, skipped: [] };
}
