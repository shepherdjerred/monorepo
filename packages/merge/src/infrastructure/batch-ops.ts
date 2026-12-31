import type { SQL } from "bun";
import { Temporal } from "@js-temporal/polyfill";
import { z } from "zod";
import {
  MergeStatusSchema,
  MergeWorkSchema,
  type MergeProducer,
  type MergeResult,
  type MergeStatus,
  type MergeSubmission,
  type MergeWork,
} from "@shepherdjerred/ops-model/merge.ts";
import type { MergeTrainConfig } from "@shepherdjerred/ops-model/merge-train.ts";
import {
  applyOutcome,
  automaticGrouping,
  batchNeedsAction,
  candidateGroup,
  claimKind,
  claimSnapshot,
  MergeError,
} from "#src/domain/scheduler.ts";
import { fromRow, load } from "./read.ts";

const worker = "merge-worker";
const leaseSeconds = 180;
export type CheckIncident = (id: string, pr: number) => Promise<boolean>;

export async function persistBatch(
  sql: SQL,
  change: MergeStatus,
  transition: {
    actor: string;
    event: string;
    claimed?: MergeWork["kind"];
    delaySeconds?: number;
  },
) {
  const { actor, event, claimed = null, delaySeconds = 0 } = transition;
  const now = Temporal.Now.instant().toString();
  const landed = change.state === "landed" || change.state === "merged";
  const snapshot = MergeStatusSchema.parse({
    ...change,
    revision: change.revision + 1,
    queuePosition: null,
    terminal: landed || change.state === "cancelled",
    needsAction: batchNeedsAction(change),
    updatedAt: now,
    landedAt: landed ? (change.landedAt ?? now) : undefined,
  });
  await sql`INSERT INTO merge_batches(id, snapshot, claimed, available_at)
    VALUES (${snapshot.id}, ${sql.json(snapshot)}, ${claimed},
      clock_timestamp() + make_interval(secs => ${delaySeconds}::int))
    ON CONFLICT(id) DO UPDATE SET snapshot = excluded.snapshot,
      claimed = excluded.claimed, available_at = excluded.available_at`;
  await sql`INSERT INTO merge_events(batch_id, revision, attempt, actor, event, snapshot)
    VALUES (${snapshot.id}, ${snapshot.revision}, ${snapshot.attempt},
      ${actor}, ${event}, ${sql.json(snapshot)})`;
  if (snapshot.terminal) {
    await sql`DELETE FROM merge_reservations WHERE batch_id = ${snapshot.id}`;
  }
  if (snapshot.terminal || snapshot.needsAction) {
    await sql.notify(
      "merge_changes",
      snapshot.id +
        ":" +
        (snapshot.terminal ? "terminal" : String(snapshot.attempt)),
    );
  }
  const { status } = await load(sql, snapshot.id);
  return status;
}

export async function reserveBatch(
  sql: SQL,
  command: MergeSubmission,
  source: { actor: string; producer: MergeProducer | undefined },
  active: CheckIncident,
) {
  const { actor, producer } = source;
  const { members, mode, incidentId } = command;
  const existing = await sql<
    unknown[]
  >`SELECT DISTINCT batch_id FROM merge_reservations
    WHERE pr IN ${sql(members.map(({ pr }) => pr))}`;
  if (existing.length > 0) {
    const id = z.object({ batch_id: z.string() }).parse(existing[0]).batch_id;
    const { status } = await load(sql, id);
    if (
      status.mode === mode &&
      status.producer === producer &&
      status.incidentId === incidentId &&
      members.length === status.members.length &&
      members.every(
        ({ pr, headSha }, index) =>
          status.members[index]?.pr === pr &&
          status.members[index].headSha === headSha,
      )
    ) {
      return status;
    }
    throw new MergeError("Pull request already reserved by " + id);
  }
  if (
    incidentId !== undefined &&
    (members[0] === undefined || !(await active(incidentId, members[0].pr)))
  ) {
    throw new MergeError(
      "Recovery requires an open main-ci incident and a repair PR linked by its current commander",
    );
  }
  const [row] = await sql<
    unknown[]
  >`SELECT 'MB-' || nextval('merge_batch_number') AS id`;
  const id = z.object({ id: z.string() }).parse(row).id;
  const now = Temporal.Now.instant().toString();
  const status = await persistBatch(
    sql,
    {
      id,
      members,
      mode,
      incidentId,
      producer,
      state: "queued",
      attempt: 1,
      revision: 0,
      prepared: null,
      reason: null,
      commits: [],
      githubRequestId: null,
      createdAt: now,
      updatedAt: now,
      queuePosition: null,
      terminal: false,
      needsAction: false,
    },
    { actor, event: "submit" },
  );
  await sql`INSERT INTO merge_reservations ${sql(members.map(({ pr }) => ({ pr, batch_id: id })))}`;
  return status;
}

/** Observe opportunities without delaying or modifying individual PRs. */
async function observeCandidates(sql: SQL, baseSha: string) {
  const rows = await sql<unknown[]>`SELECT * FROM merge_queue
    WHERE state = 'ready' AND incident IS NULL AND snapshot->>'mode' = 'single'
    AND snapshot->'prepared'->>'baseSha' = ${baseSha} ORDER BY position LIMIT ${automaticGrouping.maximum}`;
  const group = candidateGroup(
    rows.map((row) => fromRow(row).status),
    baseSha,
  );
  if (group.length > 0) {
    await sql`INSERT INTO merge_candidates(base_sha, members)
      VALUES (${baseSha}, ${sql.json(group)}) ON CONFLICT DO NOTHING`;
  }
}

async function shouldHoldReadyForTrain(
  sql: SQL,
  trainConfig: MergeTrainConfig,
): Promise<boolean> {
  if (!trainConfig.enabled) return false;
  if (trainConfig.trainFirst) return true;
  const [waitingRow] = await sql<unknown[]>`
    SELECT count(*)::int AS cnt FROM merge_queue
    WHERE incident IS NULL
      AND snapshot->>'trainId' IS NULL
      AND state IN ('queued', 'checking', 'ready')`;
  return z.object({ cnt: z.int() }).parse(waitingRow).cnt >= 2;
}

function buildClaimedWork(
  saved: MergeStatus,
  kind: MergeWork["kind"],
  trainConfig: MergeTrainConfig,
  recovery: MergeWork["recovery"],
): MergeWork {
  const isTrainPrepare = kind === "prepare" && trainConfig.enabled;
  const trainMode =
    isTrainPrepare && (saved.incidentId === undefined || trainConfig.trainFirst)
      ? true
      : undefined;
  const trainFirst =
    isTrainPrepare && trainConfig.trainFirst ? true : undefined;
  return MergeWorkSchema.parse({
    id: saved.id,
    attempt: saved.attempt,
    revision: saved.revision,
    members: saved.members,
    mode: saved.mode,
    kind,
    trainMode,
    trainFirst,
    prepared: saved.prepared,
    githubRequestId: saved.githubRequestId,
    recovery,
    producer: saved.producer,
    landedAt: saved.landedAt,
    landedCommits: saved.state === "landed" ? saved.commits : undefined,
  });
}

/** Only on an idle tick. Use the last actual assembly, never a predicted base.
 * Keep the window ahead of the filters so a full current group stops the scan. */
async function idleRecheck(sql: SQL, config: MergeTrainConfig) {
  if (!config.enabled || !config.trainFirst) return;
  const width = Math.min(8, config.maxBatchSize, config.maxPrsPerTrain);
  const [row] = await sql<unknown[]>`
    WITH verifying AS (
      SELECT t.base_sha, e.recorded_at FROM merge_trains t
      JOIN merge_train_events e ON e.train_id = t.id
        AND e.attempt = (t.snapshot->>'attempt')::int AND e.event = 'assembled'
      WHERE t.state = 'verifying'
      ORDER BY e.recorded_at DESC LIMIT 1
    ), upcoming AS (
      SELECT * FROM merge_queue
      WHERE state = 'queued' AND incident IS NULL
        AND snapshot->>'trainId' IS NULL
        AND snapshot->>'trainEligibleBaseSha' IS NOT NULL
      ORDER BY position LIMIT ${width}
    )
    SELECT q.* FROM upcoming q CROSS JOIN verifying v
    WHERE q.snapshot->>'producer' IS NULL
      AND (q.snapshot->>'mode' = 'single'
        OR (q.snapshot->>'mode' = 'atomic' AND jsonb_array_length(q.snapshot->'members') = 2))
      AND q.snapshot->>'trainEligibleBaseSha' <> v.base_sha
      AND q.available_at < v.recorded_at
      AND NOT EXISTS (
        SELECT 1 FROM merge_trains
        WHERE state IN ('landing','reconciling','unknown','ready','assembling','coalescing')
           OR (state = 'verifying' AND snapshot->>'incidentId' IS NOT NULL)
      )
      -- A claim moves available_at to its lease expiry. A result resets it
      -- to at least the current time. Leave the worker to regular traffic.
      AND NOT EXISTS (
        SELECT 1 FROM merge_batches
        WHERE snapshot->>'trainId' IS NULL
          AND available_at >= statement_timestamp() - interval '1 minute'
      )
    ORDER BY q.position LIMIT 1`;
  return row;
}

export async function nextBatchWork(
  sql: SQL,
  active: CheckIncident,
  trainConfig: MergeTrainConfig,
) {
  const trainFirstActive = trainConfig.enabled && trainConfig.trainFirst;
  const holdReadyForTrain = await shouldHoldReadyForTrain(sql, trainConfig);
  const [ordinary] = await sql<unknown[]>`WITH cohort AS (
      SELECT id FROM merge_queue
      WHERE state IN ('queued','ready','checking') AND incident IS NULL
        AND snapshot->>'mode' = 'single'
        AND snapshot->>'trainId' IS NULL
      ORDER BY position LIMIT ${automaticGrouping.maximum}
    )
    SELECT * FROM merge_queue
    WHERE available_at <= clock_timestamp()
      AND snapshot->>'trainId' IS NULL
      AND (
        state IN ('dispatching','reconciling','unknown','landed')
        OR (
          state IN ('queued','checking')
          AND (NOT ${trainConfig.enabled}::boolean OR snapshot->>'trainEligibleBaseSha' IS NULL)
        )
        OR (
          state = 'ready'
          AND NOT ${trainFirstActive}::boolean
          AND (incident IS NOT NULL OR NOT ${holdReadyForTrain}::boolean)
          AND NOT EXISTS (
            SELECT 1 FROM merge_batches WHERE state IN ('dispatching','reconciling','unknown')
          )
          AND NOT EXISTS (
            SELECT 1 FROM merge_trains WHERE state IN ('landing','reconciling','unknown')
          )
        )
      )
    ORDER BY (state IN ('dispatching','reconciling','unknown')) DESC,
      incident IS NOT NULL DESC,
      (state = 'ready' AND snapshot->>'mode' = 'atomic') DESC,
      (state = 'queued' AND snapshot->>'reason' IS NULL
        AND (SELECT count(*) FROM cohort) >= ${automaticGrouping.minimum} AND id IN (SELECT id FROM cohort)) DESC,
      (state = 'ready') DESC, available_at, position
    LIMIT 1`;
  const row = ordinary ?? (await idleRecheck(sql, trainConfig));
  if (row === undefined) return null;
  const { status } = fromRow(row);
  const kind = claimKind(status.state);
  let recovery: MergeWork["recovery"];
  if (kind !== "reconcile" && status.incidentId !== undefined) {
    const member = status.members[0];
    if (
      !member ||
      status.mode !== "single" ||
      !(await active(status.incidentId, member.pr))
    ) {
      await persistBatch(
        sql,
        {
          ...status,
          state: "needs-action",
          reason:
            "Incident authorization is no longer valid. Cancel and submit normally.",
        },
        { actor: worker, event: "incident-closed" },
      );
      return null;
    }
    recovery = {
      incidentId: status.incidentId,
      ...member,
      baseSha: status.prepared?.baseSha ?? null,
    };
  }
  // A lost refresh lease must be reclaimable by the ordinary prepare query.
  const candidate =
    ordinary === undefined
      ? {
          ...status,
          trainEligibleBaseSha: undefined,
          reason: "Rechecking frozen head while another train verifies",
        }
      : status;
  const saved = await persistBatch(sql, claimSnapshot(candidate, kind), {
    actor: worker,
    event: "claim-" + kind,
    claimed: kind,
    delaySeconds: leaseSeconds,
  });
  return buildClaimedWork(saved, kind, trainConfig, recovery);
}

export async function finishBatchWork(sql: SQL, result: MergeResult) {
  const { status, claimed } = await load(sql, result.id);
  if (
    claimed === null ||
    result.attempt !== status.attempt ||
    result.revision !== status.revision
  ) {
    throw new MergeError("Stale work result");
  }
  const change = applyOutcome(status, claimed, result.outcome);
  const backoff =
    result.outcome.kind === "landed"
      ? 60
      : result.outcome.kind === "pending"
        ? 15
        : result.outcome.kind === "unknown"
          ? 30
          : 0;
  const saved = await persistBatch(sql, change, {
    actor: worker,
    event: result.outcome.kind,
    delaySeconds: backoff,
  });
  if (result.outcome.kind === "ready" && status.mode === "single") {
    await observeCandidates(sql, result.outcome.prepared.baseSha);
  }
  return saved;
}
