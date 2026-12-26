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
import type { CheckIncident } from "./batch-ops.ts";
import { load } from "./read.ts";
import { MergeError } from "./scheduler.ts";
import { markIncidentRevoked, maybeCoalesceTrain } from "./train-coalesce.ts";
import {
  propagateTrainOutcome,
  type PersistBatchFn,
} from "./train-propagate.ts";
import { withoutBatch } from "./train-reassemble.ts";
import {
  applyTrainOutcome,
  claimTrainSnapshot,
  includedTrainMembers,
  trainClaimKind,
  trainNeedsAction,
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
    needsAction: trainNeedsAction(change),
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
    incidentId?: string | undefined;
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
      flakeRetries: 0,
      ...(params.incidentId === undefined
        ? {}
        : { incidentId: params.incidentId }),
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

/** Once the worker claims a train, its combined commit may hold the batch. */
export async function removeFromWaitingTrain(
  sql: SQL,
  trainId: string,
  batchId: string,
  actor: string,
): Promise<void> {
  const { status, claimed } = await loadTrain(sql, trainId);
  if (claimed !== null || status.state !== "assembling")
    throw new MergeError(
      `Batch is currently active in Merge Train ${trainId} (${status.state}). It can be cancelled only while the train waits to assemble.`,
    );
  const left = withoutBatch(status, batchId, "Cancelled by operator");
  await persistTrain(sql, left, { actor, event: "member-cancelled" });
}

async function revokeInvalidRecoveryTrain(
  sql: SQL,
  status: MergeTrainStatus,
  active: CheckIncident,
  persistBatch: PersistBatchFn,
): Promise<boolean> {
  if (status.incidentId === undefined) return false;
  const included = includedTrainMembers(status);
  const firstPr = included[0]?.members[0]?.pr;
  if (firstPr !== undefined && (await active(status.incidentId, firstPr))) {
    return false;
  }
  const trainReason = "Incident authorization is no longer valid";
  await persistTrain(
    sql,
    {
      ...status,
      state: "cancelled",
      reason: trainReason,
      members: status.members.map((member) =>
        member.status === "included"
          ? { ...member, status: "needs_action", reason: trainReason }
          : member,
      ),
    },
    {
      actor: worker,
      event: "incident-closed",
      branchCleaned: status.branchName === null,
    },
  );
  for (const member of included) {
    const { status: batch } = await load(sql, member.batchId);
    if (batch.terminal) continue;
    await markIncidentRevoked(sql, batch, persistBatch);
  }
  return true;
}

export async function nextTrainWork(
  sql: SQL,
  config: MergeTrainConfig,
  persistBatch: PersistBatchFn,
  active: CheckIncident,
): Promise<MergeTrainWork | null> {
  await maybeCoalesceTrain(sql, config, {
    active,
    persistBatch,
    createTrain: createTrainRecord,
  });
  const [row] = await sql<unknown[]>`
    SELECT snapshot, claimed, branch_cleaned FROM merge_trains
    WHERE available_at <= clock_timestamp() AND (
      state IN ('landing', 'reconciling', 'unknown', 'landed', 'verifying')
      OR (
        state IN ('coalescing', 'assembling')
        AND (
          snapshot->>'incidentId' IS NOT NULL
          OR NOT EXISTS (
            SELECT 1 FROM merge_trains other
            WHERE other.id <> merge_trains.id
              AND (
                other.state IN ('verifying', 'ready', 'landing', 'reconciling', 'unknown')
                OR (other.state = 'assembling' AND other.claimed = 'assemble')
              )
          )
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
      (state = 'landed') DESC,
      available_at,
      id
    LIMIT 1`;
  if (row === undefined) return null;
  const { status, branchCleaned } = parseTrainRow(row);
  const kind = trainClaimKind(status, branchCleaned);
  if (
    (kind === "assemble" || kind === "land") &&
    (await revokeInvalidRecoveryTrain(sql, status, active, persistBatch))
  ) {
    return null;
  }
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
    flakeRetries: saved.flakeRetries,
    flakeRetryEnabled: config.flakeRetryEnabled,
    // Left out when off, so a worker from before ejecting still parses this.
    ...(config.ejectEnabled
      ? {
          ejectEnabled: true,
          ...(saved.infraRetries === undefined
            ? {}
            : { infraRetries: saved.infraRetries }),
        }
      : {}),
    ...(saved.incidentId === undefined ? {} : { incidentId: saved.incidentId }),
    kind,
    baseSha: saved.baseSha,
    branchName: saved.branchName,
    trainSha: saved.trainSha,
    members: saved.members,
    landedAt: saved.landedAt,
  });
}

function trainOutcomeBackoff(outcome: MergeTrainOutcome): number {
  if (outcome.kind === "unknown") return 30;
  if (outcome.kind === "landed") return 15;
  if (outcome.kind === "pending" || outcome.kind === "assembled") return 10;
  return 0;
}

function trainOutcomeEvent(outcome: MergeTrainOutcome): string {
  if (outcome.kind === "stale-base" && outcome.flakeRetry === true) {
    return "flake-retry";
  }
  if (
    (outcome.kind === "stale-base" || outcome.kind === "ci-failed") &&
    outcome.configError === true
  ) {
    return "config-error";
  }
  return outcome.kind;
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
      event: trainOutcomeEvent(result.outcome),
      delaySeconds: trainOutcomeBackoff(result.outcome),
      branchCleaned:
        result.outcome.kind === "cleaned" ||
        result.outcome.kind === "all-evicted",
    },
  );
  await propagateTrainOutcome(
    sql,
    {
      saved,
      activeBefore,
      outcome: result.outcome,
      createChild: createTrainRecord,
    },
    persistBatch,
  );
  return saved;
}
