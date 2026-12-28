import {
  MAX_TRAIN_MEMBERS,
  type MergeTrainConfig,
  type MergeTrainMember,
  type MergeTrainOutcome,
  type MergeTrainStatus,
} from "@shepherdjerred/ops-model/merge-train.ts";
import type { SQL } from "bun";
import { fromRow, load } from "#src/read.ts";
import { MergeError } from "#src/scheduler.ts";
import { toTrainMember } from "#src/train-coalesce.ts";
import type { PersistBatchFn } from "#src/train-propagate.ts";

const LOOKAHEAD = 4;

export async function assignMembers(
  sql: SQL,
  { id, size }: { id: string; size: number },
  members: readonly MergeTrainMember[],
  persistBatch: PersistBatchFn,
) {
  for (const member of members) {
    const { status: batch } = await load(sql, member.batchId);
    await persistBatch(
      sql,
      {
        ...batch,
        state: "queued",
        prepared: null,
        trainId: id,
        reason: `Queued in Merge Train ${id} (${String(size)} batch(es))`,
      },
      { actor: "merge-worker", event: "train-assign" },
    );
  }
}

function ordinaryInitialAssembly(status: MergeTrainStatus) {
  return (
    status.state === "assembling" &&
    status.attempt === 1 &&
    status.parentTrainId === null &&
    status.incidentId === undefined &&
    status.members.length > 1 &&
    status.members.length < MAX_TRAIN_MEMBERS &&
    status.members.every((m) => m.status === "included")
  );
}

// Check for waiting work before asking the worker to stop after staging.
// The first event distinguishes an ordinary train from a spare slot.
export async function offerRefill(
  sql: SQL,
  status: MergeTrainStatus,
  config: MergeTrainConfig,
  supported: boolean,
) {
  if (
    !supported ||
    !config.enabled ||
    !config.trainFirst ||
    status.revision !== 1 ||
    !ordinaryInitialAssembly(status)
  )
    return false;
  const rows = await sql<unknown[]>`
    SELECT 1 FROM merge_train_events
    WHERE train_id = ${status.id} AND revision = 1 AND event = 'coalesce'
      AND NOT EXISTS (SELECT 1 FROM merge_queue WHERE incident IS NOT NULL AND position IS NOT NULL)
      AND EXISTS (SELECT 1 FROM merge_queue
        WHERE incident IS NULL AND claimed IS NULL AND snapshot->>'trainId' IS NULL
        AND (state = 'ready' OR (state = 'queued' AND snapshot->>'trainEligibleBaseSha' IS NOT NULL)))`;
  return rows.length > 0;
}

export function applyRefill(
  status: MergeTrainStatus,
  outcome: Extract<MergeTrainOutcome, { kind: "refill" }>,
): MergeTrainStatus {
  const byId = new Map(
    outcome.evicted.map((item) => [item.batchId, item.reason]),
  );
  if (
    !ordinaryInitialAssembly(status) ||
    status.revision !== 2 ||
    byId.size !== outcome.evicted.length ||
    byId.size >= status.members.length ||
    [...byId.keys()].some((id) => !status.members.some((m) => m.batchId === id))
  ) {
    throw new MergeError("Invalid assembly vacancies");
  }
  // There is no published branch yet. Keep the attempt, drop all staged
  // trees and retain the evictions in the history of this train.
  return {
    ...status,
    baseSha: outcome.baseSha,
    members: status.members.map((member): MergeTrainMember => {
      const reason = byId.get(member.batchId);
      return reason === undefined
        ? { ...member, expectedTreeSha: null }
        : {
            ...member,
            status: "evicted_conflict",
            reason,
            expectedTreeSha: null,
          };
    }),
  };
}

/** Called under the queue lock before releasing the evicted batches, so
 * a requeued conflict cannot immediately fill its own place. */
export async function reserveReplacements(
  sql: SQL,
  status: MergeTrainStatus,
  config: MergeTrainConfig | undefined,
  persistBatch: PersistBatchFn,
): Promise<MergeTrainStatus> {
  const claim = await sql<unknown[]>`
    SELECT 1 FROM merge_train_events WHERE train_id = ${status.id}
    AND revision = ${status.revision} AND event = 'claim-assemble-refill'`;
  if (config === undefined || claim.length !== 1)
    throw new MergeError("No refill grant for this assembly");
  const kept = status.members.filter((m) => m.status === "included");
  const added: MergeTrainMember[] = [];
  if (config.enabled && config.trainFirst) {
    const candidates = await sql<unknown[]>`
      SELECT * FROM merge_queue
      WHERE incident IS NULL AND claimed IS NULL AND snapshot->>'trainId' IS NULL
        AND NOT EXISTS (SELECT 1 FROM merge_queue WHERE incident IS NOT NULL AND position IS NOT NULL)
        AND (state = 'ready' OR (state = 'queued' AND snapshot->>'trainEligibleBaseSha' IS NOT NULL))
      ORDER BY position LIMIT ${LOOKAHEAD}`;
    const slots = Math.min(
      status.members.length - kept.length,
      config.maxBatchSize - kept.length,
      MAX_TRAIN_MEMBERS - status.members.length,
    );
    let room =
      config.maxPrsPerTrain -
      kept.reduce((sum, m) => sum + m.members.length, 0);
    for (const row of candidates) {
      if (added.length >= slots || room <= 0) break;
      const { status: batch } = fromRow(row);
      if (batch.members.length > room) continue;
      added.push(toTrainMember(batch));
      room -= batch.members.length;
    }
  }
  await assignMembers(
    sql,
    { id: status.id, size: kept.length + added.length },
    added,
    persistBatch,
  );
  return {
    ...status,
    members: [...status.members, ...added],
    reason: `Reassembling ${String(kept.length)} surviving batch(es) with ${String(added.length)} replacement(s) before CI`,
  };
}
