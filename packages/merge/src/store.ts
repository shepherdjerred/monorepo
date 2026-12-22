import { SQL } from "bun";
import { z } from "zod";
import type {
  MergeBotRetry,
  MergeClaim,
  MergeMutation,
  MergeProducer,
  MergeResult,
  MergeStatus,
  MergeSubmission,
} from "@shepherdjerred/ops-model/merge.ts";
import {
  DEFAULT_MERGE_TRAIN_CONFIG,
  type MergeTrainConfig,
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
import { load, MergeChangeBroker, readList, waitForBatch } from "./read.ts";
import {
  finishTrainWork,
  loadTrain,
  nextTrainWork,
  readTrainList,
} from "./train-store.ts";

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
      (sql) => reserveBatch(sql, input, { actor, producer }, this.active),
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
        return persistBatch(sql, mutate(status, operation, input), {
          actor,
          event: operation,
        });
      },
    );
  }

  botRetry(input: MergeBotRetry) {
    return this.command(
      input.requestId,
      { operation: "bot-retry", input },
      async (sql) => {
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
        if (
          member?.pr !== input.pr ||
          member.headSha !== input.previousHeadSha
        ) {
          throw new MergeError("Bot auto-rebase target head mismatch");
        }
        if (status.attempt !== 1) {
          throw new MergeError("Bot auto-rebase is capped at one retry");
        }
        const prior = await sql<unknown[]>`
          SELECT 1 FROM merge_events
          WHERE batch_id = ${status.id} AND event = 'bot-auto-rebase'
          LIMIT 1`;
        if (prior.length > 0) {
          throw new MergeError("Bot auto-rebase already attempted for batch");
        }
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
      const work = await nextTrainWork(
        sql,
        trainConfig,
        persistBatch,
        this.active,
      );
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
      const status = await finishTrainWork(sql, input, persistBatch);
      await record(sql, input.requestId, payload, null);
      return status;
    });
  }
}
