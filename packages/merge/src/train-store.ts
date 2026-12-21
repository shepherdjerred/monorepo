import { Temporal } from "@js-temporal/polyfill";
import {
  MergeTrainStatusSchema,
  MergeTrainWorkSchema,
  type MergeTrainConfig,
  type MergeTrainMember,
  type MergeTrainOutcome,
  type MergeTrainResult,
  type MergeTrainStatus,
  type MergeTrainWork,
} from "@shepherdjerred/ops-model/merge-train.ts";
import type { SQL } from "bun";
import { z } from "zod";
import { fromRow, load } from "./read.ts";
import { MergeError } from "./scheduler.ts";
import {
  applyLandedBatchUpdate,
  propagateCiFailed,
  propagateEvictions,
  propagateProgress,
  type PersistBatchFn,
} from "./train-propagate.ts";
import {
  applyTrainOutcome,
  claimTrainSnapshot,
  includedTrainMembers,
  trainClaimKind,
  trainTerminal,
} from "./train-scheduler.ts";

const worker = "merge-worker";
const trainLeaseSeconds = 240;

const TrainRowSchema = z.object({
  snapshot: MergeTrainStatusSchema,
  claimed: MergeTrainWorkSchema.shape.kind.nullable(),
  branch_cleaned: z.boolean(),
});

function parseTrainRow(input: unknown) {
  const row = TrainRowSchema.parse(input);
  return {
    status: row.snapshot,
    claimed: row.claimed,
    branchCleaned: row.branch_cleaned,
  };
}

export async function loadTrain(sql: SQL, id: string) {
  const [row] = await sql<unknown[]>`
    SELECT snapshot, claimed, branch_cleaned FROM merge_trains WHERE id = ${id}`;
  if (row === undefined) throw new MergeError("Merge train not found", 404);
  return parseTrainRow(row);
}

export async function readTrainList(sql: SQL) {
  const rows = await sql<unknown[]>`
    SELECT snapshot, claimed, branch_cleaned FROM merge_trains
    ORDER BY (state IN ('merged', 'bisected', 'failed', 'cancelled')),
      snapshot->>'updatedAt' DESC, id LIMIT 101`;
  return {
    items: rows.slice(0, 100).map((row) => parseTrainRow(row).status),
    truncated: rows.length > 100,
  };
}

async function persistTrain(
  sql: SQL,
  change: MergeTrainStatus,
  options: {
    actor: string;
    event: string;
    claimed?: MergeTrainWork["kind"];
    delaySeconds?: number;
    branchCleaned?: boolean;
  },
): Promise<MergeTrainStatus> {
  const {
    actor,
    event,
    claimed = null,
    delaySeconds = 0,
    branchCleaned = false,
  } = options;
  const now = Temporal.Now.instant().toString();
  const landed = change.state === "landed" || change.state === "merged";
  const terminal = trainTerminal(change.state);
  const snapshot = MergeTrainStatusSchema.parse({
    ...change,
    revision: change.revision + 1,
    terminal,
    needsAction:
      change.state === "unknown" ||
      (change.state === "merged" && change.mainPipeline?.status !== "success"),
    updatedAt: now,
    landedAt: landed ? (change.landedAt ?? now) : undefined,
  });
  await sql`
    INSERT INTO merge_trains(id, snapshot, claimed, available_at, branch_cleaned)
    VALUES (${snapshot.id}, ${sql.json(snapshot)}, ${claimed},
      clock_timestamp() + make_interval(secs => ${delaySeconds}::int), ${branchCleaned})
    ON CONFLICT(id) DO UPDATE SET
      snapshot = excluded.snapshot,
      claimed = excluded.claimed,
      available_at = excluded.available_at,
      branch_cleaned = merge_trains.branch_cleaned OR excluded.branch_cleaned`;
  for (const [position, member] of snapshot.members.entries()) {
    await sql`
      INSERT INTO merge_train_members(train_id, batch_id, position, status)
      VALUES (${snapshot.id}, ${member.batchId}, ${position + 1}, ${member.status})
      ON CONFLICT(train_id, batch_id) DO UPDATE SET
        position = excluded.position,
        status = excluded.status`;
  }
  await sql`
    INSERT INTO merge_train_events(train_id, revision, attempt, actor, event, snapshot)
    VALUES (${snapshot.id}, ${snapshot.revision}, ${snapshot.attempt},
      ${actor}, ${event}, ${sql.json(snapshot)})`;
  return snapshot;
}

async function createTrainRecord(
  sql: SQL,
  params: {
    baseSha: string;
    members: readonly MergeTrainMember[];
    parentTrainId: string | null;
    reason: string;
  },
  persistBatch: PersistBatchFn,
): Promise<MergeTrainStatus> {
  const [row] = await sql<
    unknown[]
  >`SELECT 'MT-' || nextval('merge_train_number') AS id`;
  const id = z.object({ id: z.string() }).parse(row).id;
  const now = Temporal.Now.instant().toString();
  const created = await persistTrain(
    sql,
    {
      id,
      attempt: 1,
      revision: 0,
      state: "assembling",
      baseSha: params.baseSha,
      branchName: null,
      trainSha: null,
      parentTrainId: params.parentTrainId,
      members: [...params.members],
      reason: params.reason,
      terminal: false,
      needsAction: false,
      createdAt: now,
      updatedAt: now,
    },
    {
      actor: worker,
      event: params.parentTrainId === null ? "coalesce" : "bisect-child",
    },
  );
  for (const member of params.members) {
    const { status: batch } = await load(sql, member.batchId);
    await persistBatch(
      sql,
      {
        ...batch,
        state: "queued",
        prepared: null,
        trainId: id,
        reason: `Queued in Merge Train ${id} (${String(params.members.length)} batch(es))`,
      },
      { actor: worker, event: "train-assign" },
    );
  }
  return created;
}

async function maybeCoalesceTrain(
  sql: SQL,
  config: MergeTrainConfig,
  persistBatch: PersistBatchFn,
): Promise<MergeTrainStatus | null> {
  if (!config.enabled) return null;
  const blockingStates = config.speculativeOverlap
    ? [
        "coalescing",
        "assembling",
        "verifying",
        "ready",
        "landing",
        "reconciling",
        "unknown",
      ]
    : [
        "coalescing",
        "assembling",
        "verifying",
        "ready",
        "landing",
        "reconciling",
        "unknown",
        "landed",
      ];
  const activeTrains = await sql<unknown[]>`
    SELECT id FROM merge_trains WHERE state IN ${sql(blockingStates)} LIMIT 1`;
  if (activeTrains.length > 0) return null;

  const eligibleRows = await sql<unknown[]>`
    SELECT * FROM merge_queue
    WHERE incident IS NULL
      AND snapshot->>'trainId' IS NULL
      AND (
        state = 'ready'
        OR (state = 'queued' AND snapshot->>'trainEligibleBaseSha' IS NOT NULL)
      )
    ORDER BY position
    LIMIT ${config.maxBatchSize}`;
  if (eligibleRows.length === 0) return null;

  const eligible = eligibleRows.map((row) => fromRow(row).status);
  const [waitingCountRow] = await sql<unknown[]>`
    SELECT count(*)::int AS cnt FROM merge_queue
    WHERE incident IS NULL
      AND snapshot->>'trainId' IS NULL
      AND state IN ('queued', 'checking', 'ready')`;
  const totalWaiting = z.object({ cnt: z.int() }).parse(waitingCountRow).cnt;

  // Idle fast-path: a single fresh ready batch with no other waiting routine
  // batches lands directly via single dispatch with 0s train overhead.
  const first = eligible[0];
  if (
    first === undefined ||
    (totalWaiting === 1 && eligible.length === 1 && first.state === "ready")
  ) {
    return null;
  }

  const oldestMs = Temporal.Instant.from(first.updatedAt).epochMilliseconds;
  const waitedSeconds =
    (Temporal.Now.instant().epochMilliseconds - oldestMs) / 1000;
  const singleStaleIdle =
    totalWaiting === 1 &&
    eligible.length === 1 &&
    first.trainEligibleBaseSha !== undefined;
  if (
    !singleStaleIdle &&
    eligible.length < config.maxBatchSize &&
    waitedSeconds < config.coalesceWindowSeconds
  ) {
    return null;
  }

  const baseSha = first.trainEligibleBaseSha ?? first.prepared?.baseSha;
  if (baseSha === undefined) return null;

  const members: MergeTrainMember[] = eligible.map((batch) => ({
    batchId: batch.id,
    members: batch.members,
    status: "included",
    expectedTreeSha: null,
    githubRequestId: null,
    landedCommits: [],
  }));
  return createTrainRecord(
    sql,
    {
      baseSha,
      members,
      parentTrainId: null,
      reason: `Coalesced ${String(members.length)} batch(es) onto ${baseSha.slice(0, 10)}`,
    },
    persistBatch,
  );
}

export async function nextTrainWork(
  sql: SQL,
  config: MergeTrainConfig,
  persistBatch: PersistBatchFn,
): Promise<MergeTrainWork | null> {
  await maybeCoalesceTrain(sql, config, persistBatch);
  const [row] = await sql<unknown[]>`
    SELECT snapshot, claimed, branch_cleaned FROM merge_trains
    WHERE available_at <= clock_timestamp() AND (
      state IN ('landing', 'reconciling', 'unknown', 'landed', 'assembling', 'coalescing', 'verifying')
      OR (
        state = 'ready'
        AND NOT EXISTS (
          SELECT 1 FROM merge_batches WHERE state IN ('dispatching', 'reconciling', 'unknown')
        )
        AND NOT EXISTS (
          SELECT 1 FROM merge_trains WHERE state IN ('landing', 'reconciling', 'unknown')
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
      (state = 'ready') DESC,
      (state = 'verifying') DESC,
      (state IN ('assembling', 'coalescing')) DESC,
      (state = 'landed') DESC,
      available_at,
      id
    LIMIT 1`;
  if (row === undefined) return null;
  const { status, branchCleaned } = parseTrainRow(row);
  const kind = trainClaimKind(status, branchCleaned);
  const saved = await persistTrain(sql, claimTrainSnapshot(status, kind), {
    actor: worker,
    event: "claim-" + kind,
    claimed: kind,
    delaySeconds: trainLeaseSeconds,
  });
  return MergeTrainWorkSchema.parse({
    id: saved.id,
    attempt: saved.attempt,
    revision: saved.revision,
    kind,
    baseSha: saved.baseSha,
    branchName: saved.branchName,
    trainSha: saved.trainSha,
    members: saved.members,
    landedAt: saved.landedAt,
  });
}

function trainOutcomeBackoff(outcome: MergeTrainOutcome): number {
  if (outcome.kind === "landed" || outcome.kind === "unknown") return 30;
  if (outcome.kind === "pending" || outcome.kind === "assembled") return 15;
  return 0;
}

export async function finishTrainWork(
  sql: SQL,
  result: MergeTrainResult,
  persistBatch: PersistBatchFn,
): Promise<MergeTrainStatus> {
  const { status, claimed } = await loadTrain(sql, result.id);
  if (
    claimed === null ||
    result.attempt !== status.attempt ||
    result.revision !== status.revision
  ) {
    throw new MergeError("Stale train work result");
  }
  const activeBefore = includedTrainMembers(status);
  const saved = await persistTrain(
    sql,
    applyTrainOutcome(status, claimed, result.outcome),
    {
      actor: worker,
      event: result.outcome.kind,
      delaySeconds: trainOutcomeBackoff(result.outcome),
      branchCleaned:
        result.outcome.kind === "cleaned" ||
        result.outcome.kind === "all-evicted",
    },
  );
  const { outcome } = result;
  switch (outcome.kind) {
    case "assembled":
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
      break;
    case "all-evicted":
      await propagateEvictions(sql, outcome.evicted, persistBatch);
      break;
    case "pending":
    case "verified":
      await propagateProgress(sql, saved, outcome, persistBatch);
      break;
    case "ci-failed":
      await propagateCiFailed(
        sql,
        { saved, activeBefore, outcome, createChild: createTrainRecord },
        persistBatch,
      );
      break;
    case "landed":
    case "merged":
      for (const item of outcome.memberResults) {
        await applyLandedBatchUpdate(sql, item, outcome, persistBatch);
      }
      break;
    case "stale-base":
    case "unknown":
    case "cleaned":
      break;
  }
  return saved;
}
