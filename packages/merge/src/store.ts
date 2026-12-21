import { SQL } from "bun";
import { Temporal } from "@js-temporal/polyfill";
import { z } from "zod";
import {
  MergeStatusSchema,
  MergeWorkSchema,
  type MergeClaim,
  type MergeMutation,
  type MergeProducer,
  type MergeResult,
  type MergeStatus,
  type MergeSubmission,
  type MergeWork,
} from "@shepherdjerred/ops-model/merge.ts";
import {
  DEFAULT_MERGE_TRAIN_CONFIG,
  type MergeTrainConfig,
  type MergeTrainResult,
} from "@shepherdjerred/ops-model/merge-train.ts";
import {
  applyOutcome,
  automaticGrouping,
  candidateGroup,
  claimKind,
  claimSnapshot,
  MergeError,
  mutate,
} from "./scheduler.ts";
import {
  fromRow,
  load,
  MergeChangeBroker,
  readList,
  waitForBatch,
} from "./read.ts";
import {
  finishTrainWork,
  loadTrain,
  nextTrainWork,
  readTrainList,
} from "./train-store.ts";

const worker = "merge-worker";
const leaseSeconds = 180;
type CheckIncident = (id: string, pr: number) => Promise<boolean>;
type ReadTrainConfig = () => Promise<MergeTrainConfig>;

// Serialize queue mutations, never GitHub traffic. The reservation PK and
// single-writer index independently enforce the two exclusion constraints.
async function lock(sql: SQL) {
  await sql`SELECT pg_advisory_xact_lock(hashtext('merge:monorepo'))`;
}

async function replay(sql: SQL, requestId: string, payload: object) {
  const [row] = await sql<unknown[]>`
    SELECT batch_id, payload = ${sql.json(payload)}::jsonb AS matches
    FROM merge_requests WHERE request_id = ${requestId}`;
  if (row === undefined) return;
  const receipt = z
    .object({ batch_id: z.string().nullable(), matches: z.boolean() })
    .parse(row);
  if (!receipt.matches)
    throw new MergeError("Request ID already used with different input");
  return receipt.batch_id;
}

async function record(
  sql: SQL,
  requestId: string,
  payload: object,
  id: string | null,
) {
  await sql`INSERT INTO merge_requests(request_id, payload, batch_id)
    VALUES (${requestId}, ${sql.json(payload)}, ${id})`;
}

async function persist(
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
    needsAction:
      change.state === "needs-action" ||
      change.state === "unknown" ||
      (change.state === "merged" && change.mainPipeline?.status !== "success"),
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

async function reserve(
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
  const status = await persist(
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

async function nextWork(
  sql: SQL,
  active: CheckIncident,
  trainConfig: MergeTrainConfig,
) {
  let holdReadyForTrain = false;
  if (trainConfig.enabled) {
    const [waitingRow] = await sql<unknown[]>`
      SELECT count(*)::int AS cnt FROM merge_queue
      WHERE incident IS NULL
        AND snapshot->>'trainId' IS NULL
        AND state IN ('queued', 'checking', 'ready')`;
    holdReadyForTrain = z.object({ cnt: z.int() }).parse(waitingRow).cnt >= 2;
  }
  // Preparations are read-only and can run while a previous owner waits
  // for GitHub. Reconciliation always takes precedence once it is due.
  // When at least five singles are already waiting, check the first ten
  // before dispatching the first ready one. Never wait for more arrivals,
  // a pending check, or a second pass through this bounded window.
  const [row] = await sql<unknown[]>`WITH cohort AS (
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
      await persist(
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
  // The transaction commits this lease *before* Temporal receives work.
  // A dispatch lease can expire only into a read-only reconcile claim.
  const saved = await persist(sql, claimSnapshot(status, kind), {
    actor: worker,
    event: "claim-" + kind,
    claimed: kind,
    delaySeconds: leaseSeconds,
  });
  const { id, attempt, revision, members, mode, prepared, githubRequestId } =
    saved;
  return MergeWorkSchema.parse({
    id,
    attempt,
    revision,
    members,
    mode,
    kind,
    trainMode:
      kind === "prepare" &&
      trainConfig.enabled &&
      saved.incidentId === undefined
        ? true
        : undefined,
    prepared,
    githubRequestId,
    recovery,
    producer: saved.producer,
    landedAt: saved.landedAt,
    landedCommits: saved.state === "landed" ? saved.commits : undefined,
  });
}

async function finish(sql: SQL, result: MergeResult) {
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
  const saved = await persist(sql, change, {
    actor: worker,
    event: result.outcome.kind,
    delaySeconds: backoff,
  });
  if (result.outcome.kind === "ready" && status.mode === "single") {
    await observeCandidates(sql, result.outcome.prepared.baseSha);
  }
  return saved;
}

export class MergeStore {
  readonly database: SQL;
  private readonly broker: MergeChangeBroker;
  private readonly readTrainConfig: ReadTrainConfig;

  constructor(
    databaseUrl: string,
    private readonly active: CheckIncident,
    readTrainConfig: ReadTrainConfig = () =>
      Promise.resolve(DEFAULT_MERGE_TRAIN_CONFIG),
  ) {
    this.database = new SQL(databaseUrl);
    this.broker = new MergeChangeBroker(databaseUrl);
    this.readTrainConfig = readTrainConfig;
  }

  async close() {
    await this.broker.close();
    await this.database.close();
  }

  async get(id: string) {
    const { status } = await load(this.database, id);
    return status;
  }

  wait(id: string, after: number, aborted: AbortSignal) {
    return waitForBatch(this.database, {
      id,
      after,
      aborted,
      broker: this.broker,
    });
  }

  list(needsAction: boolean) {
    return readList(this.database, needsAction);
  }

  private async command(
    requestId: string,
    payload: object,
    apply: (sql: SQL) => Promise<MergeStatus>,
  ) {
    return this.database.begin(async (sql) => {
      await lock(sql);
      const prior = await replay(sql, requestId, payload);
      if (prior !== undefined && prior !== null) {
        const previous = await load(sql, prior);
        return previous.status;
      }
      const status = await apply(sql);
      await record(sql, requestId, payload, status.id);
      return status;
    });
  }

  submit(actor: string, input: MergeSubmission, producer?: MergeProducer) {
    return this.command(
      input.requestId,
      { actor, producer, operation: "submit", input },
      (sql) => reserve(sql, input, { actor, producer }, this.active),
    );
  }

  update(
    actor: string,
    id: string,
    operation: "retry" | "cancel",
    input: MergeMutation,
  ) {
    return this.command(
      input.requestId,
      { actor, operation, id, input },
      async (sql) => {
        const { status } = await load(sql, id);
        if (status.trainId !== undefined) {
          throw new MergeError(
            `Batch is currently active in Merge Train ${status.trainId}`,
          );
        }
        return persist(sql, mutate(status, operation, input), {
          actor,
          event: operation,
        });
      },
    );
  }

  result(input: MergeResult) {
    return this.command(
      input.requestId,
      { operation: "result", input },
      (sql) => finish(sql, input),
    );
  }

  async claim(input: MergeClaim) {
    const trainConfig = await this.readTrainConfig();
    return this.database.begin(async (sql) => {
      await lock(sql);
      const payload = { operation: "claim" };
      // Never replay a capability to write. A worker that did not receive
      // its response leaves the intent behind for read-only reconciliation.
      if ((await replay(sql, input.requestId, payload)) !== undefined)
        return { work: null };
      const work = await nextWork(sql, this.active, trainConfig);
      // An empty tick grants no capability and needs no durable receipt.
      if (work !== null) await record(sql, input.requestId, payload, work.id);
      return { work };
    });
  }

  listTrains() {
    return readTrainList(this.database);
  }

  async getTrain(id: string) {
    const { status } = await loadTrain(this.database, id);
    return status;
  }

  async trainClaim(input: MergeClaim) {
    const trainConfig = await this.readTrainConfig();
    return this.database.begin(async (sql) => {
      await lock(sql);
      const payload = { operation: "train-claim" };
      if ((await replay(sql, input.requestId, payload)) !== undefined)
        return { work: null };
      const work = await nextTrainWork(sql, trainConfig, persist);
      if (work !== null) await record(sql, input.requestId, payload, null);
      return { work };
    });
  }

  async trainResult(input: MergeTrainResult) {
    return this.database.begin(async (sql) => {
      await lock(sql);
      const payload = { operation: "train-result", input };
      if ((await replay(sql, input.requestId, payload)) !== undefined) {
        const previous = await loadTrain(sql, input.id);
        return previous.status;
      }
      const status = await finishTrainWork(sql, input, persist);
      await record(sql, input.requestId, payload, null);
      return status;
    });
  }
}
