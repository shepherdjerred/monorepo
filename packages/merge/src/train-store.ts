import { Temporal } from "@js-temporal/polyfill";
import type { MergeTrainMainCoverageRequest } from "@shepherdjerred/ops-model/merge.ts";
import {
  MergeTrainStatusSchema,
  MergeTrainWorkSchema,
  type MergeTrainConfig,
  type MergeTrainEvidence,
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
import {
  type CreateTrainFn,
  markIncidentRevoked,
  maybeCoalesceTrain,
} from "./train-coalesce.ts";
import { claimableTrain } from "./train/claim.ts";
import { coveredMain } from "./train/covered-main.ts";
import {
  landingEvidence,
  openLanding,
  siblingLandedTip,
} from "./train-landing.ts";
import {
  propagateTrainOutcome,
  type PersistBatchFn,
} from "./train-propagate.ts";
import { acceptedIsolation, withoutBatch } from "./train-reassemble.ts";
import {
  assignMembers,
  offerRefill,
  reserveReplacements,
} from "./train/refill.ts";
import {
  applyTrainOutcome,
  claimTrainSnapshot,
  includedTrainMembers,
  trainClaimKind,
  trainNeedsAction,
  trainOwnsMain,
  trainTerminal,
  trainWork,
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
    keepAvailableAt?: boolean;
    branchCleaned?: boolean;
    evidence?: MergeTrainEvidence | undefined;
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
      available_at = CASE WHEN ${options.keepAvailableAt === true}::boolean
        THEN merge_trains.available_at ELSE excluded.available_at END,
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
    INSERT INTO merge_train_events(train_id, revision, attempt, actor, event, snapshot, evidence)
    VALUES (${snapshot.id}, ${snapshot.revision}, ${snapshot.attempt},
      ${actor}, ${event}, ${sql.json(snapshot)},
      ${options.evidence === undefined ? null : sql.json(options.evidence)})`;
  return snapshot;
}

const createTrainRecord: CreateTrainFn = async (sql, params, persistBatch) => {
  const waitingId = params.spareSlot?.waitingId;
  if (waitingId !== undefined && waitingId !== null) {
    // Under the queue lock, record this unclaimed root or sibling's one yield.
    // Keep its poll time even if the new group immediately fails or is cancelled.
    const { status } = await loadTrain(sql, waitingId);
    await persistTrain(sql, status, {
      actor: worker,
      event: "yielded-slot",
      keepAvailableAt: true,
    });
  }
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
      event:
        params.spareSlot === undefined
          ? params.parentTrainId === null
            ? "coalesce"
            : "bisect-child"
          : "coalesce-spare",
    },
  );
  await assignMembers(
    sql,
    { id, size: params.members.length },
    params.members,
    persistBatch,
  );
  return created;
};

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
  caller: { active: CheckIncident; recordsLanding: boolean; refill: boolean },
): Promise<MergeTrainWork | null> {
  const { active, recordsLanding } = caller;
  await maybeCoalesceTrain(sql, config, {
    active,
    persistBatch,
    createTrain: createTrainRecord,
  });
  const row = await claimableTrain(sql, config.maxParallelTrains);
  if (row === undefined) return null;
  const { status, branchCleaned } = parseTrainRow(row);
  const kind = trainClaimKind(status, branchCleaned);
  if (
    (kind === "assemble" || kind === "land") &&
    (await revokeInvalidRecoveryTrain(sql, status, active, persistBatch))
  ) {
    return null;
  }
  const evidence =
    kind === "reconcile" && trainOwnsMain(status.state)
      ? await landingEvidence(sql, status)
      : { members: status.members };
  const refill = await offerRefill(sql, status, config, caller.refill);
  const saved = await persistTrain(
    sql,
    claimTrainSnapshot({ ...status, members: evidence.members }, kind),
    {
      actor: worker,
      event: refill ? "claim-assemble-refill" : "claim-" + kind,
      claimed: kind,
      delaySeconds: trainLeaseSeconds,
    },
  );
  // Only a worker that asks for the record keeps one, and only that worker
  // accepts the extra field: both sides reject fields they do not know.
  if (kind === "land" && recordsLanding) await openLanding(sql, saved);
  const siblingTip =
    kind === "verify" && config.maxParallelTrains > 1
      ? await siblingLandedTip(sql, saved)
      : undefined;
  const work = trainWork(saved, kind, config, {
    undispatched: recordsLanding ? evidence.undispatched : undefined,
    siblingLandedTip: siblingTip,
  });
  return refill ? { ...work, refillEnabled: true } : work;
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

function eventEvidence(
  status: MergeTrainStatus,
  outcome: MergeTrainOutcome,
): MergeTrainEvidence | undefined {
  if (outcome.kind === "pending" && outcome.landingGate !== undefined)
    return { landingGate: outcome.landingGate };
  if (outcome.kind === "stale-base" && outcome.stalePass !== undefined)
    return { stalePass: outcome.stalePass };
  if (outcome.kind === "merged" && outcome.mainWorkflows !== undefined)
    return { mainWorkflows: outcome.mainWorkflows };
  if (outcome.kind === "ci-failed") {
    const isolated = acceptedIsolation(
      status,
      includedTrainMembers(status),
      outcome.isolateBatchId,
    );
    if (isolated !== undefined) return { isolateBatchId: isolated.batchId };
  }
  return undefined;
}

export function markTrainCoveredInStore(
  sql: SQL,
  input: MergeTrainMainCoverageRequest,
  persistBatch: PersistBatchFn,
): Promise<MergeTrainStatus> {
  return coveredMain.markTrainCovered(sql, input, {
    loadTrain,
    persistTrain,
    persistBatch,
  });
}

export async function finishTrainWork(
  sql: SQL,
  result: MergeTrainResult,
  persistBatch: PersistBatchFn,
  refillConfig: MergeTrainConfig | undefined,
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
  const change = applyTrainOutcome(status, claimed, result.outcome);
  const saved = await persistTrain(
    sql,
    result.outcome.kind === "refill"
      ? await reserveReplacements(sql, change, refillConfig, persistBatch)
      : change,
    {
      actor: worker,
      event: trainOutcomeEvent(result.outcome),
      evidence: eventEvidence(status, result.outcome),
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
