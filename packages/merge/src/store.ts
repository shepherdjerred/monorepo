import { Temporal } from "@js-temporal/polyfill";
import { SQL } from "bun";
import { z } from "zod";
import type {
  MergeBotRebaseCheckpointRequest,
  MergeBotRetry,
  MergeClaim,
  MergeMutation,
  MergePriorityRequest,
  MergeProducer,
  MergeResult,
  MergeStatus,
  MergeSubmission,
} from "@shepherdjerred/ops-model/merge.ts";
import {
  DEFAULT_MERGE_TRAIN_CONFIG,
  type MergeTrainConfig,
  type MergeTrainProgress,
  type MergeTrainResult,
} from "@shepherdjerred/ops-model/merge-train.ts";
import {
  finishBatchWork,
  nextBatchWork,
  persistBatch,
  reserveBatch,
  type CheckIncident,
} from "./batch-ops.ts";
import { MergeError, mutate } from "./scheduler.ts";
import { readMergeMetricsSnapshot } from "./metrics.ts";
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
  removeFromWaitingTrain,
} from "./train-store.ts";
import { recordDispatch } from "./train-landing.ts";
import { grantPriority, readPriority } from "./train/priority.ts";

type ReadTrainConfig = () => Promise<MergeTrainConfig>;
type ReadMainCiRed = () => Promise<boolean>;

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

async function requireBotRebaseEligible(
  sql: SQL,
  input: { id: string; pr: number; previousHeadSha: string },
) {
  const { status } = await load(sql, input.id);
  if (
    status.state !== "needs-action" ||
    status.mode !== "single" ||
    status.members.length !== 1 ||
    status.incidentId !== undefined ||
    status.trainId !== undefined
  ) {
    throw new MergeError(
      "Only an unqueued single routine blocked batch is eligible for bot auto-rebase",
    );
  }
  const member = status.members[0];
  if (member?.pr !== input.pr || member.headSha !== input.previousHeadSha) {
    throw new MergeError("Bot auto-rebase target head mismatch");
  }
  if (status.attempt !== 1) {
    throw new MergeError("Bot auto-rebase is capped at one retry");
  }
  const prior = await sql<unknown[]>`
    SELECT 1 FROM merge_events
    WHERE batch_id = ${status.id}
      AND event IN ('bot-auto-rebase', 'bot-rebase-conflict', 'bot-rebase-expired', 'bot-rebase-unexpected-head')
    LIMIT 1`;
  if (prior.length > 0) {
    throw new MergeError("Bot auto-rebase already settled for batch");
  }
  return status;
}

export class MergeStore {
  readonly database: SQL;
  private readonly broker: MergeChangeBroker;
  private readonly readTrainConfig: ReadTrainConfig;
  private readonly readMainCiRed: ReadMainCiRed;

  constructor(
    databaseUrl: string,
    private readonly active: CheckIncident,
    readTrainConfig: ReadTrainConfig = () =>
      Promise.resolve(DEFAULT_MERGE_TRAIN_CONFIG),
    readMainCiRed: ReadMainCiRed = () => Promise.resolve(false),
  ) {
    this.database = new SQL(databaseUrl);
    this.broker = new MergeChangeBroker(databaseUrl);
    this.readTrainConfig = readTrainConfig;
    this.readMainCiRed = readMainCiRed;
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
      (sql) => reserveBatch(sql, input, { actor, producer }, this.active),
    );
  }

  async prioritize(actor: string, id: string, input: MergePriorityRequest) {
    const config = await this.readTrainConfig();
    await this.command(
      input.requestId,
      { actor, operation: "prioritize", id, input },
      (sql) => grantPriority(sql, id, input, config),
    );
    return readPriority(this.database, input.requestId);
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
        // Validate the request first, so a refused one leaves the train alone.
        const changed = mutate(status, operation, input);
        if (status.trainId !== undefined) {
          await removeFromWaitingTrain(sql, status.trainId, id, actor);
        }
        return persistBatch(
          sql,
          { ...changed, trainId: undefined },
          { actor, event: operation },
        );
      },
    );
  }

  botRebaseCheckpoint(input: MergeBotRebaseCheckpointRequest) {
    return this.command(
      input.requestId,
      { operation: "bot-rebase-checkpoint", input },
      async (sql) => {
        const status = await requireBotRebaseEligible(sql, input);
        if (input.action === "start") {
          const existing = status.botRebasePending;
          if (
            existing !== undefined &&
            existing.pr === input.pr &&
            existing.previousHeadSha === input.previousHeadSha &&
            existing.expectedUpdateFromSha === input.expectedUpdateFromSha
          ) {
            return status;
          }
          return persistBatch(
            sql,
            {
              ...status,
              botRebasePending: {
                pr: input.pr,
                previousHeadSha: input.previousHeadSha,
                expectedUpdateFromSha: input.expectedUpdateFromSha,
                requestedAt: Temporal.Now.instant().toString(),
              },
            },
            { actor: "merge-worker", event: "bot-rebase-requested" },
          );
        }
        return persistBatch(
          sql,
          {
            ...status,
            botRebasePending: undefined,
            ...(input.action === "unexpected-head"
              ? {
                  reason: `PR #${String(input.pr)} changed after it was queued at ${input.previousHeadSha}, and not through the merge queue's own branch update, so it was not retried automatically. Review the new commits, then resubmit with the current head.`,
                }
              : {}),
          },
          { actor: "merge-worker", event: `bot-rebase-${input.action}` },
        );
      },
    );
  }

  botRetry(input: MergeBotRetry) {
    return this.command(
      input.requestId,
      { operation: "bot-retry", input },
      async (sql) => {
        if (input.headSha === input.previousHeadSha) {
          throw new MergeError(
            "Bot auto-rebase retry requires an updated head SHA",
            400,
          );
        }
        const status = await requireBotRebaseEligible(sql, input);
        return persistBatch(
          sql,
          mutate(status, "retry", {
            requestId: input.requestId,
            expectedAttempt: 1,
            members: [{ pr: input.pr, headSha: input.headSha }],
          }),
          { actor: "merge-worker", event: "bot-auto-rebase" },
        );
      },
    );
  }

  result(input: MergeResult) {
    return this.command(
      input.requestId,
      { operation: "result", input },
      (sql) => finishBatchWork(sql, input),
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
      const work = await nextBatchWork(sql, this.active, trainConfig);
      // An empty tick grants no capability and needs no durable receipt.
      if (work !== null) await record(sql, input.requestId, payload, work.id);
      const pendingRows = await sql<unknown[]>`
        SELECT *, NULL::integer AS position FROM merge_batches
        WHERE state = 'needs-action'
          AND snapshot->'botRebasePending' IS NOT NULL
        ORDER BY id
        LIMIT 5`;
      const pendingBotRebases = pendingRows.map((row) => fromRow(row).status);
      return {
        work,
        ...(pendingBotRebases.length > 0 ? { pendingBotRebases } : {}),
      };
    });
  }

  listTrains() {
    return readTrainList(this.database);
  }

  async getTrain(id: string) {
    const { status } = await loadTrain(this.database, id);
    return status;
  }

  metricsSnapshot() {
    return readMergeMetricsSnapshot(this.database, this.readMainCiRed);
  }

  async trainClaim(input: MergeClaim, recordsLanding = false, refill = false) {
    const trainConfig = await this.readTrainConfig();
    return this.database.begin(async (sql) => {
      await lock(sql);
      const payload = { operation: "train-claim" };
      if ((await replay(sql, input.requestId, payload)) !== undefined)
        return { work: null };
      const work = await nextTrainWork(sql, trainConfig, persistBatch, {
        active: this.active,
        recordsLanding,
        refill,
      });
      if (work !== null) await record(sql, input.requestId, payload, null);
      return { work };
    });
  }

  async trainProgress(input: MergeTrainProgress) {
    return this.database.begin(async (sql) => {
      await lock(sql);
      await recordDispatch(sql, input, await loadTrain(sql, input.id));
      return { recorded: true };
    });
  }

  async trainResult(input: MergeTrainResult) {
    const refillConfig =
      input.outcome.kind === "refill"
        ? await this.readTrainConfig()
        : undefined;
    return this.database.begin(async (sql) => {
      await lock(sql);
      const payload = { operation: "train-result", input };
      if ((await replay(sql, input.requestId, payload)) !== undefined) {
        const previous = await loadTrain(sql, input.id);
        return previous.status;
      }
      const status = await finishTrainWork(
        sql,
        input,
        persistBatch,
        refillConfig,
      );
      await record(sql, input.requestId, payload, null);
      return status;
    });
  }
}
