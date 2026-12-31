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
import { admissionOrder } from "./train/priority.ts";
import type { PersistBatchFn } from "./train-propagate.ts";

const worker = "merge-worker";
const MAX_TRAIN_PRS = 30;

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

type SpareSlot =
  | { kind: "initial"; waitingId: string }
  | { kind: "split"; waitingId: string | null };

const SlotSchema = z.object({
  total: z.int(),
  can_share: z.boolean(),
  waiting_id: z.string().nullable(),
  assembled_id: z.string().nullable(),
});

/** A regular root can share once just after assembly or while its second
 * half is waiting. A lone split can still share with a single batch. */
async function trainAdmission(
  sql: SQL,
  config: MergeTrainConfig,
): Promise<"regular" | SpareSlot | null> {
  const [row] = await sql<unknown[]>`
    WITH active AS (
      SELECT id, state, claimed, snapshot, base_sha, snapshot->>'parentTrainId' AS parent_id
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
        ) = 1
        -- A lone split can already need a retry before its next verify poll.
        AND (count(*) <> 1 OR NOT EXISTS (
          SELECT 1 FROM active child
          JOIN merge_trains sibling ON sibling.base_sha = child.base_sha
          CROSS JOIN LATERAL jsonb_array_elements(sibling.snapshot->'members') member
          WHERE child.parent_id IS NOT NULL AND child.state = 'verifying'
            AND sibling.state IN ('landed', 'merged')
            AND member->>'status' = 'landed'
            AND member->'landedCommits'->>-1 <> child.base_sha
        )) AS can_share,
      min(id) FILTER (
        WHERE state = 'assembling' AND claimed IS NULL AND snapshot->>'revision' = '1'
          -- A child, a spare group or a root that already shared cannot yield again.
          AND (SELECT event FROM merge_train_events
               WHERE train_id = active.parent_id AND revision = 1) = 'coalesce'
          AND NOT EXISTS (SELECT 1 FROM merge_train_events
                          WHERE train_id = active.parent_id AND event = 'yielded-slot')
      ) AS waiting_id,
      min(id) FILTER (
        WHERE state = 'verifying' AND claimed IS NULL AND parent_id IS NULL
          AND snapshot->>'incidentId' IS NULL AND snapshot->>'attempt' = '1'
          AND (SELECT event FROM merge_train_events
               WHERE train_id = active.id AND revision = 1) = 'coalesce'
          -- Only before the first poll. The yield itself advances the revision.
          AND (SELECT event FROM merge_train_events
               WHERE train_id = active.id AND revision = (active.snapshot->>'revision')::int) = 'assembled'
          -- Count surviving PRs, but never let a single atomic stack share.
          AND EXISTS (
            SELECT 1 FROM jsonb_array_elements(active.snapshot->'members') member
            WHERE member->>'status' = 'included'
            HAVING count(*) >= 2 AND sum(jsonb_array_length(member->'members')) >= 4
          )
          AND NOT EXISTS (SELECT 1 FROM merge_batches WHERE incident IS NOT NULL
                          AND state IN ('queued', 'checking', 'ready', 'dispatching', 'reconciling', 'unknown'))
      ) AS assembled_id
    FROM active`;
  const slot = SlotSchema.parse(row);
  if (slot.total === 0) return "regular";
  if (config.maxParallelTrains !== 2) return null;
  if (
    slot.total === 1 &&
    config.speculativeOverlap &&
    slot.assembled_id !== null
  ) {
    return { kind: "initial", waitingId: slot.assembled_id };
  }
  if (!slot.can_share) return null;
  if (slot.total === 1) return { kind: "split", waitingId: null };
  if (slot.total !== 2 || slot.waiting_id === null) return null;
  return { kind: "split", waitingId: slot.waiting_id };
}

function spareLimit(limit: number): number {
  return Math.max(1, Math.min(4, Math.floor(limit / 2)));
}

/** Only expand the original pair when three fit within half the budget. */
function initialLimit(limit: number): number {
  return Math.max(2, Math.min(3, Math.floor(limit / 2)));
}

function trainLimits(
  config: MergeTrainConfig,
  admission: "regular" | SpareSlot,
) {
  if (admission !== "regular" && admission.kind === "initial") {
    return {
      batchLimit: initialLimit(config.maxBatchSize),
      prLimit: initialLimit(config.maxPrsPerTrain),
      spareSlot: admission,
    };
  }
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

function describeAdmission(
  slot: SpareSlot | undefined,
  count: { batches: number; prs: number },
  baseSha: string,
  order: { promoted: readonly MergeStatus[]; skipped: readonly string[] },
): string {
  const base = baseSha.slice(0, 10);
  const { promoted, skipped } = order;
  if (promoted.length > 0)
    return `Operator priority for ${promoted.map((b) => b.id).join(", ")} in ${String(count.batches)} batches onto ${base}`;
  if (slot === undefined)
    return `Coalesced ${String(count.batches)} batch(es) onto ${base}`;
  if (slot.kind === "initial") {
    const gap =
      skipped.length === 0
        ? ""
        : `. Kept ${skipped.join(", ")} queued to avoid splitting stacks.`;
    return `Admitted ${String(count.prs)} first-time PRs alongside ${slot.waitingId} onto ${base}${gap}`;
  }
  return `Admitted ${String(count.batches)} first-time batch(es) alongside a split onto ${base}`;
}

/** A regular train can take an oversized first stack. The initial spare
 * must fit its budget and carry at least two PRs to justify another run. */
function fitsSpareSlot(
  slot: SpareSlot | undefined,
  prs: number,
  prLimit: number,
): boolean {
  return slot?.kind !== "initial" || (prs >= 2 && prs <= prLimit);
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

  // Only regular groups can honor time-limited operator requests.
  const { batchLimit, prLimit, spareSlot } = trainLimits(config, admission);
  const freshOnly = spareSlot !== undefined;
  const order = await admissionOrder(sql, {
    batchLimit,
    prLimit,
    spare: spareSlot?.kind,
    trainFirst: config.trainFirst,
  });
  if (order.eligible.length === 0) return null;
  const { selected, cappedByPrLimit } = selectBatchesForTrain(
    order.eligible,
    prLimit,
  );
  const prs = selected.reduce((n, b) => n + b.members.length, 0);
  if (!fitsSpareSlot(spareSlot, prs, prLimit)) return null;
  const [waitingCountRow] = await sql<unknown[]>`
    SELECT count(*)::int AS cnt FROM merge_queue
    WHERE incident IS NULL
      AND snapshot->>'trainId' IS NULL
      AND state IN ('queued', 'checking', 'ready')`;
  const totalWaiting = z.object({ cnt: z.int() }).parse(waitingCountRow).cnt;
  // Spares never wait. shouldHoldCoalesce already checks the regular batch limit.
  const capped = freshOnly || cappedByPrLimit;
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
      reason: describeAdmission(
        spareSlot,
        { batches: members.length, prs },
        baseSha,
        order,
      ),
    },
    deps.persistBatch,
  );
}
