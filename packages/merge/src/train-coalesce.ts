import { Temporal } from "@js-temporal/polyfill";
import type { MergeStatus } from "@shepherdjerred/ops-model/merge.ts";
import type {
  MergeTrainConfig,
  MergeTrainMember,
  MergeTrainStatus,
} from "@shepherdjerred/ops-model/merge-train.ts";
import type { SQL } from "bun";
import { z } from "zod";
import type { CheckIncident } from "./batch-ops.ts";
import { fromRow } from "./read.ts";
import type { PersistBatchFn } from "./train-propagate.ts";

const worker = "merge-worker";
const MAX_TRAIN_PRS = 30;

type SpareSlot = { waitingId: string | null };

export type CreateTrainFn = (
  sql: SQL,
  params: {
    baseSha: string;
    members: readonly MergeTrainMember[];
    parentTrainId: string | null;
    reason: string;
    incidentId?: string | undefined;
    spareSlot?: SpareSlot | undefined;
  },
  persistBatch: PersistBatchFn,
) => Promise<MergeTrainStatus>;

export function selectBatchesForTrain(
  eligible: readonly MergeStatus[],
  maxPrsPerTrain: number,
): { selected: MergeStatus[]; cappedByPrLimit: boolean } {
  const selected: MergeStatus[] = [];
  let totalPrs = 0;
  for (const batch of eligible) {
    const count = batch.members.length;
    const fits =
      selected.length === 0
        ? count <= MAX_TRAIN_PRS
        : totalPrs + count <= maxPrsPerTrain;
    if (!fits) return { selected, cappedByPrLimit: true };
    selected.push(batch);
    totalPrs += count;
  }
  return { selected, cappedByPrLimit: false };
}

function isTrainFull(
  selected: readonly MergeStatus[],
  config: MergeTrainConfig,
  capped: boolean,
): boolean {
  if (capped || selected.length >= config.maxBatchSize) return true;
  const totalPrs = selected.reduce(
    (sum, batch) => sum + batch.members.length,
    0,
  );
  return totalPrs >= config.maxPrsPerTrain;
}

export function shouldHoldCoalesce(
  selected: readonly MergeStatus[],
  totalWaiting: number,
  config: MergeTrainConfig,
  capped = false,
): boolean {
  const first = selected[0];
  if (first === undefined) return true;
  const singleWaiting = totalWaiting === 1 && selected.length === 1;
  if (singleWaiting) {
    if (config.trainFirst) return false;
    // Idle fast-path (trainFirst disabled): a single fresh ready batch with no
    // other waiting routine batches lands directly via v1 single dispatch.
    if (first.state === "ready") return true;
    if (first.trainEligibleBaseSha !== undefined) return false;
  }
  if (isTrainFull(selected, config, capped)) return false;
  const oldestMs = Temporal.Instant.from(first.updatedAt).epochMilliseconds;
  const waitedSeconds =
    (Temporal.Now.instant().epochMilliseconds - oldestMs) / 1000;
  return waitedSeconds < config.coalesceWindowSeconds;
}

export function toTrainMember(batch: MergeStatus): MergeTrainMember {
  return {
    batchId: batch.id,
    members: batch.members,
    status: "included",
    expectedTreeSha: null,
    githubRequestId: null,
    landedCommits: [],
  };
}

export async function markIncidentRevoked(
  sql: SQL,
  batch: MergeStatus,
  persistBatch: PersistBatchFn,
): Promise<void> {
  await persistBatch(
    sql,
    {
      ...batch,
      state: "needs-action",
      trainId: undefined,
      trainEligibleBaseSha: undefined,
      prepared: null,
      reason:
        "Incident authorization is no longer valid. Cancel and submit normally.",
    },
    { actor: worker, event: "incident-closed" },
  );
}

async function maybeCoalesceRecoveryTrain(
  sql: SQL,
  active: CheckIncident,
  persistBatch: PersistBatchFn,
  createTrain: CreateTrainFn,
): Promise<MergeTrainStatus | null> {
  const blocking = await sql<unknown[]>`
    SELECT id FROM merge_trains
    WHERE state IN ('landing', 'reconciling', 'unknown')
       OR (
         snapshot->>'incidentId' IS NOT NULL
         AND state IN ('coalescing', 'assembling', 'verifying', 'ready')
       )
    LIMIT 1`;
  if (blocking.length > 0) return null;

  const rows = await sql<unknown[]>`
    SELECT * FROM merge_queue
    WHERE incident IS NOT NULL
      AND snapshot->>'trainId' IS NULL
      AND (
        state = 'ready'
        OR (state = 'queued' AND snapshot->>'trainEligibleBaseSha' IS NOT NULL)
      )
    ORDER BY position`;
  for (const row of rows) {
    const { status: batch } = fromRow(row);
    const firstMember = batch.members[0];
    const incidentId = batch.incidentId;
    const valid =
      incidentId !== undefined &&
      firstMember !== undefined &&
      batch.mode === "single" &&
      (await active(incidentId, firstMember.pr));
    if (!valid) {
      await markIncidentRevoked(sql, batch, persistBatch);
      continue;
    }
    const baseSha = batch.trainEligibleBaseSha ?? batch.prepared?.baseSha;
    if (baseSha === undefined) continue;
    return createTrain(
      sql,
      {
        baseSha,
        incidentId,
        members: [toTrainMember(batch)],
        parentTrainId: null,
        reason: `Priority-0 recovery train for ${incidentId} onto ${baseSha.slice(0, 10)}`,
      },
      persistBatch,
    );
  }
  return null;
}

const SlotSchema = z.object({
  total: z.int(),
  can_share: z.boolean(),
  waiting_id: z.string().nullable(),
});

/** A lone split can share with a single batch. Only the untouched second
 * half of a regular root may yield to a group, once, before it starts. */
async function trainAdmission(
  sql: SQL,
  config: MergeTrainConfig,
): Promise<"regular" | SpareSlot | null> {
  const [row] = await sql<unknown[]>`
    WITH active AS (
      SELECT id, state, claimed, snapshot, snapshot->>'parentTrainId' AS parent_id
      FROM merge_trains
      WHERE state IN ('coalescing', 'assembling', 'verifying', 'ready', 'landing', 'reconciling', 'unknown')
         OR (state = 'landed' AND NOT ${config.speculativeOverlap}::boolean)
      LIMIT 3 -- Three or more means a queue of splits, never a spare slot.
    )
    SELECT count(*)::int AS total,
      bool_and(
        parent_id IS NOT NULL AND snapshot->>'incidentId' IS NULL
        AND snapshot->>'attempt' = '1'
        AND state IN ('coalescing', 'assembling', 'verifying')
      ) AND count(DISTINCT parent_id) = 1
        AND count(*) FILTER (
          WHERE state = 'verifying' OR (state = 'assembling' AND claimed = 'assemble')
        ) = 1 AS can_share,
      min(id) FILTER (
        WHERE state = 'assembling' AND claimed IS NULL AND snapshot->>'revision' = '1'
          -- A bisect child or a spare group cannot sponsor another group.
          AND (SELECT event FROM merge_train_events
               WHERE train_id = active.parent_id AND revision = 1) = 'coalesce'
      ) AS waiting_id
    FROM active`;
  const slot = SlotSchema.parse(row);
  if (slot.total === 0) return "regular";
  if (config.maxParallelTrains !== 2 || !slot.can_share) return null;
  if (slot.total === 1) return { waitingId: null };
  if (slot.total !== 2 || slot.waiting_id === null) return null;
  return { waitingId: slot.waiting_id };
}

function spareLimit(limit: number): number {
  return Math.max(1, Math.min(4, Math.floor(limit / 2)));
}

function trainLimits(
  config: MergeTrainConfig,
  admission: "regular" | SpareSlot,
) {
  if (admission === "regular") {
    return {
      batchLimit: config.maxBatchSize,
      prLimit: config.maxPrsPerTrain,
      spareSlot: undefined,
    };
  }
  return {
    batchLimit:
      admission.waitingId === null ? 1 : spareLimit(config.maxBatchSize),
    prLimit: spareLimit(config.maxPrsPerTrain),
    spareSlot: admission,
  };
}

export async function maybeCoalesceTrain(
  sql: SQL,
  config: MergeTrainConfig,
  deps: {
    active: CheckIncident;
    persistBatch: PersistBatchFn;
    createTrain: CreateTrainFn;
  },
): Promise<MergeTrainStatus | null> {
  if (!config.enabled) return null;
  if (config.trainFirst) {
    const recovery = await maybeCoalesceRecoveryTrain(
      sql,
      deps.active,
      deps.persistBatch,
      deps.createTrain,
    );
    if (recovery !== null) return recovery;
  }
  const admission = await trainAdmission(sql, config);
  if (admission === null) return null;

  // Regular groups take the oldest batches including repairs. Reserve the
  // extra slot for batches that would otherwise wait for their first train.
  const { batchLimit, prLimit, spareSlot } = trainLimits(config, admission);
  const splitSlot = spareSlot !== undefined;
  const eligibleRows = await sql<unknown[]>`
    SELECT * FROM merge_queue
    WHERE incident IS NULL
      AND snapshot->>'trainId' IS NULL
      AND (NOT ${splitSlot}::boolean OR NOT EXISTS (
        SELECT 1 FROM merge_train_members WHERE batch_id = merge_queue.id
      ))
      AND (
        state = 'ready'
        OR (state = 'queued' AND snapshot->>'trainEligibleBaseSha' IS NOT NULL)
      )
    ORDER BY position
    LIMIT ${batchLimit}`;
  if (eligibleRows.length === 0) return null;

  const eligible = eligibleRows.map((row) => fromRow(row).status);
  const { selected, cappedByPrLimit } = selectBatchesForTrain(
    eligible,
    prLimit,
  );
  const [waitingCountRow] = await sql<unknown[]>`
    SELECT count(*)::int AS cnt FROM merge_queue
    WHERE incident IS NULL
      AND snapshot->>'trainId' IS NULL
      AND state IN ('queued', 'checking', 'ready')`;
  const totalWaiting = z.object({ cnt: z.int() }).parse(waitingCountRow).cnt;
  // Take what is ready now. Waiting to fill a group would delay the other half.
  const capped = splitSlot || cappedByPrLimit || selected.length >= batchLimit;
  if (shouldHoldCoalesce(selected, totalWaiting, config, capped)) {
    return null;
  }
  const baseSha =
    selected[0]?.trainEligibleBaseSha ?? selected[0]?.prepared?.baseSha;
  if (baseSha === undefined) return null;

  const members = selected.map((batch) => toTrainMember(batch));
  return deps.createTrain(
    sql,
    {
      baseSha,
      members,
      parentTrainId: null,
      spareSlot,
      reason: splitSlot
        ? `Admitted ${String(members.length)} first-time batch(es) alongside a split onto ${baseSha.slice(0, 10)}`
        : `Coalesced ${String(members.length)} batch(es) onto ${baseSha.slice(0, 10)}`,
    },
    deps.persistBatch,
  );
}

/**
 * The train to work on next. Up to `maxParallelTrains` run CI at once, and only
 * one ever lands. A recovery train waits for none of the others.
 */
export async function claimableTrain(
  sql: SQL,
  maxParallelTrains: number,
): Promise<unknown> {
  const [row] = await sql<unknown[]>`
    SELECT snapshot, claimed, branch_cleaned FROM merge_trains
    WHERE available_at <= clock_timestamp() AND (
      state IN ('landing', 'reconciling', 'unknown', 'landed')
      OR (
        -- Main moves commit by commit while the other train lands.
        state = 'verifying'
        AND (
          ${maxParallelTrains}::int = 1
          OR NOT EXISTS (
            SELECT 1 FROM merge_trains WHERE state IN ('landing', 'reconciling', 'unknown')
          )
        )
      )
      OR (
        state IN ('coalescing', 'assembling')
        AND (
          snapshot->>'incidentId' IS NOT NULL
          OR (
            SELECT count(*) + count(*) FILTER (
              -- Main is about to move, so a new branch would start out stale.
              WHERE other.state IN ('ready', 'landing', 'reconciling', 'unknown')
            )
            FROM merge_trains other
            WHERE other.id <> merge_trains.id
              AND (
                other.state IN ('verifying', 'ready', 'landing', 'reconciling', 'unknown')
                OR (other.state = 'assembling' AND other.claimed = 'assemble')
              )
          ) < ${maxParallelTrains}
        )
      )
      OR (
        state = 'ready'
        AND NOT EXISTS (
          SELECT 1 FROM merge_batches WHERE state IN ('dispatching', 'reconciling', 'unknown')
        )
        AND NOT EXISTS (
          SELECT 1 FROM merge_trains WHERE state IN ('landing', 'reconciling', 'unknown')
        )
        AND (
          snapshot->>'incidentId' IS NOT NULL
          OR NOT EXISTS (
            SELECT 1 FROM merge_trains
            WHERE snapshot->>'incidentId' IS NOT NULL
              AND state IN ('coalescing', 'assembling', 'verifying', 'ready')
          )
        )
      )
      OR (
        state IN ('merged', 'bisected', 'failed', 'cancelled')
        AND branch_name IS NOT NULL
        AND NOT branch_cleaned
      )
    )
    ORDER BY
      (state IN ('landing', 'reconciling', 'unknown')) DESC,
      (snapshot->>'incidentId' IS NOT NULL AND state NOT IN ('merged', 'bisected', 'failed', 'cancelled')) DESC,
      (state = 'ready') DESC,
      (state = 'verifying') DESC,
      (state IN ('assembling', 'coalescing')) DESC,
      -- Give the admitted group its slot ahead of further split siblings.
      (${maxParallelTrains}::int = 2 AND state IN ('assembling', 'coalescing')
        AND snapshot->>'parentTrainId' IS NULL) DESC,
      (state = 'landed') DESC,
      available_at,
      id
    LIMIT 1`;
  return row;
}
