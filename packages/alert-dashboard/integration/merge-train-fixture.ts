import {
  MergeClaimResponseSchema,
  MergeStatusSchema,
  type MergeOutcome,
} from "@shepherdjerred/ops-model/merge.ts";
import {
  MergeTrainClaimResponseSchema,
  MergeTrainStatusSchema,
  type MergeTrainConfig,
  type MergeTrainOutcome,
  type MergeTrainWork,
} from "@shepherdjerred/ops-model/merge-train.ts";
import { woodpeckerPipelineLink } from "@shepherdjerred/ops-model/tool-links.ts";
import { expect } from "vitest";
import {
  createMergeTestDb,
  MERGE_BASE_PATH as base,
  MERGE_INTERNAL_PATH as internal,
  MERGE_OPERATOR_HEADERS as operator,
  mountMergeTestApp,
} from "./merge-fixture.ts";

const workerToken = crypto.randomUUID();
export const auth = { Authorization: "Bearer " + workerToken };
export const uuid = () => crypto.randomUUID();
export const baseSha = "b".repeat(40);
export const trainSha = "c".repeat(40);
export const tree1 = "1".repeat(40);
export const tree2 = "2".repeat(40);
export const commit1 = "3".repeat(40);
export const commit2 = "4".repeat(40);
export const mainPipeline = {
  id: 88,
  url: woodpeckerPipelineLink(88).url,
  status: "success" as const,
  duplicateCount: 0,
  urls: [woodpeckerPipelineLink(88).url],
  reason: "Published exact Merge Train tip",
};

function single(pr: number, incidentId?: string) {
  return {
    requestId: uuid(),
    mode: "single",
    ...(incidentId === undefined ? {} : { incidentId }),
    members: [{ pr, headSha: String(pr % 10).repeat(40) }],
  };
}

function atomic(prs: readonly number[]) {
  return {
    requestId: uuid(),
    mode: "atomic",
    members: prs.map((pr) => ({ pr, headSha: String(pr % 10).repeat(40) })),
  };
}

export async function setup(
  configOverrides: Partial<MergeTrainConfig> = {},
  options: {
    activeIncident?: (id: string, pr: number) => Promise<boolean>;
  } = {},
) {
  const { handle, sql } = await createMergeTestDb();
  const trainConfig: MergeTrainConfig = {
    enabled: true,
    coalesceWindowSeconds: 0,
    maxBatchSize: 6,
    maxPrsPerTrain: 15,
    speculativeOverlap: true,
    trainFirst: false,
    flakeRetryEnabled: true,
    ejectEnabled: false,
    maxParallelTrains: 1,
    ...configOverrides,
  };
  const { app, module, post } = mountMergeTestApp({
    databaseUrl: handle.url,
    workerToken,
    ...(options.activeIncident === undefined
      ? {}
      : { activeIncident: options.activeIncident }),
    trainConfig: () => Promise.resolve(trainConfig),
  });

  async function submitPr(pr: number, incidentId?: string) {
    const res = await post(base, single(pr, incidentId));
    expect(res.status).toBe(200);
    return MergeStatusSchema.parse(await res.json());
  }

  async function submitStack(prs: readonly number[]) {
    const res = await post(base, atomic(prs));
    expect(res.status).toBe(200);
    return MergeStatusSchema.parse(await res.json());
  }

  async function claimBatch() {
    const res = await post(internal + "/claim", { requestId: uuid() }, auth);
    expect(res.status).toBe(200);
    return MergeClaimResponseSchema.parse(await res.json()).work;
  }

  async function reportBatch(
    work: { id: string; attempt: number; revision: number },
    outcome: MergeOutcome,
  ) {
    const res = await post(
      internal + "/result",
      {
        requestId: uuid(),
        id: work.id,
        attempt: work.attempt,
        revision: work.revision,
        outcome,
      },
      auth,
    );
    expect(res.status).toBe(200);
    return MergeStatusSchema.parse(await res.json());
  }

  async function claimTrain(
    query = "?recordsLanding=1",
  ): Promise<MergeTrainWork | null> {
    const res = await post(
      internal + "/train/claim" + query,
      { requestId: uuid() },
      auth,
    );
    expect(res.status).toBe(200);
    return MergeTrainClaimResponseSchema.parse(await res.json()).work;
  }

  async function reportDispatch(
    work: MergeTrainWork,
    batchId: string,
    githubRequestId: string | null = null,
  ) {
    const res = await post(
      internal + "/train/progress",
      {
        id: work.id,
        attempt: work.attempt,
        revision: work.revision,
        dispatch: { kind: "dispatch", batchId, githubRequestId },
      },
      auth,
    );
    return res.status;
  }

  async function readBatch(id: string) {
    const res = await app.request(`${base}/${id}`, { headers: operator });
    return MergeStatusSchema.parse(await res.json());
  }

  async function expireLease(id: string) {
    await sql`UPDATE merge_trains SET available_at = now() WHERE id = ${id}`;
  }

  async function reportTrain(work: MergeTrainWork, outcome: MergeTrainOutcome) {
    const res = await post(
      internal + "/train/result",
      {
        requestId: uuid(),
        id: work.id,
        attempt: work.attempt,
        revision: work.revision,
        outcome,
      },
      auth,
    );
    expect(res.status).toBe(200);
    return MergeTrainStatusSchema.parse(await res.json());
  }

  return {
    app,
    sql,
    post,
    submitPr,
    submitStack,
    claimBatch,
    reportBatch,
    claimTrain,
    reportDispatch,
    readBatch,
    expireLease,
    reportTrain,
    async [Symbol.asyncDispose]() {
      await module.close?.();
      await sql.close();
      await handle.drop();
    },
  };
}

/** Submit single PRs that pass preparation and wait for a train. */
export async function queueForTrain(
  fx: Awaited<ReturnType<typeof setup>>,
  prs: readonly number[],
) {
  const batches = [];
  for (const pr of prs) batches.push(await fx.submitPr(pr));
  for (const expected of batches) {
    const work = await fx.claimBatch();
    if (!work) throw new Error("Expected prepare");
    expect(work.id).toBe(expected.id);
    await fx.reportBatch(work, {
      kind: "needs-train",
      baseSha,
      reason: "Eligible",
    });
  }
  return batches;
}
