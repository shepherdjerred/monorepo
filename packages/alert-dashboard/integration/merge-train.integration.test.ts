import {
  MergeClaimResponseSchema,
  MergeStatusSchema,
  type MergeOutcome,
} from "@shepherdjerred/ops-model/merge.ts";
import {
  MergeTrainClaimResponseSchema,
  MergeTrainListSchema,
  MergeTrainStatusSchema,
  type MergeTrainConfig,
  type MergeTrainOutcome,
  type MergeTrainWork,
} from "@shepherdjerred/ops-model/merge-train.ts";
import { woodpeckerPipelineLink } from "@shepherdjerred/ops-model/tool-links.ts";
import { expect, test } from "vitest";
import {
  createMergeTestDb,
  MERGE_BASE_PATH as base,
  MERGE_INTERNAL_PATH as internal,
  MERGE_OPERATOR_HEADERS as operator,
  mountMergeTestApp,
} from "./merge-fixture.ts";

const workerToken = crypto.randomUUID();
const auth = { Authorization: "Bearer " + workerToken };
const uuid = () => crypto.randomUUID();
const baseSha = "b".repeat(40);
const trainSha = "c".repeat(40);
const tree1 = "1".repeat(40);
const tree2 = "2".repeat(40);
const commit1 = "3".repeat(40);
const commit2 = "4".repeat(40);
const mainPipeline = {
  id: 88,
  url: woodpeckerPipelineLink(88).url,
  status: "success" as const,
  duplicateCount: 0,
  urls: [woodpeckerPipelineLink(88).url],
  reason: "Published exact Merge Train tip",
};

function single(pr: number) {
  return {
    requestId: uuid(),
    mode: "single",
    members: [{ pr, headSha: String(pr % 10).repeat(40) }],
  };
}

async function setup(configOverrides: Partial<MergeTrainConfig> = {}) {
  const { handle, sql } = await createMergeTestDb();
  const trainConfig: MergeTrainConfig = {
    enabled: true,
    coalesceWindowSeconds: 0,
    maxBatchSize: 6,
    speculativeOverlap: true,
    ...configOverrides,
  };
  const { app, module, post } = mountMergeTestApp({
    databaseUrl: handle.url,
    workerToken,
    trainConfig: () => Promise.resolve(trainConfig),
  });

  async function submitPr(pr: number) {
    const res = await post(base, single(pr));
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

  async function claimTrain(): Promise<MergeTrainWork | null> {
    const res = await post(
      internal + "/train/claim",
      { requestId: uuid() },
      auth,
    );
    expect(res.status).toBe(200);
    return MergeTrainClaimResponseSchema.parse(await res.json()).work;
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
    submitPr,
    claimBatch,
    reportBatch,
    claimTrain,
    reportTrain,
    async [Symbol.asyncDispose]() {
      await module.close?.();
      await sql.close();
      await handle.drop();
    },
  };
}

test("coalesces behind-main PRs, evicts a conflicting PR, verifies, lands, and merges cleanly", async () => {
  await using fx = await setup();
  const b1 = await fx.submitPr(201);
  const b2 = await fx.submitPr(202);
  const b3 = await fx.submitPr(203);

  for (const expected of [b1, b2, b3]) {
    const work = await fx.claimBatch();
    expect(work?.id).toBe(expected.id);
    expect(work?.trainMode).toBe(true);
    if (!work) throw new Error("Expected prepare work");
    await fx.reportBatch(work, {
      kind: "needs-train",
      baseSha,
      reason: "Behind main; eligible for Merge Train",
    });
  }
  // Regular batch claim yields null once all are train-eligible.
  expect(await fx.claimBatch()).toBeNull();

  const assemble = await fx.claimTrain();
  expect(assemble?.kind).toBe("assemble");
  expect(assemble?.members.map((m) => m.batchId)).toEqual([
    b1.id,
    b2.id,
    b3.id,
  ]);
  if (!assemble) throw new Error("Expected assemble work");

  const verifying = await fx.reportTrain(assemble, {
    kind: "assembled",
    baseSha,
    branchName: "merge-train/MT-1-a1",
    trainSha,
    included: [
      { batchId: b1.id, expectedTreeSha: tree1 },
      { batchId: b3.id, expectedTreeSha: tree2 },
    ],
    evicted: [{ batchId: b2.id, pr: 202, reason: "Merge conflict" }],
  });
  expect(verifying.state).toBe("verifying");

  // Evicted batch moved to needs-action while clean members stayed queued in MT-1.
  const evictedRes = await fx.app.request(`${base}/${b2.id}`, {
    headers: operator,
  });
  const evicted = MergeStatusSchema.parse(await evictedRes.json());
  expect(evicted).toMatchObject({
    state: "needs-action",
    affectedPr: 202,
  });
  expect(evicted.trainId).toBeUndefined();

  await fx.sql`UPDATE merge_trains SET available_at = now() WHERE id = ${assemble.id}`;
  const verify = await fx.claimTrain();
  expect(verify?.kind).toBe("verify");
  if (!verify) throw new Error("Expected verify work");
  await fx.reportTrain(verify, {
    kind: "verified",
    pipelineUrl: woodpeckerPipelineLink(87).url,
  });

  const land = await fx.claimTrain();
  expect(land?.kind).toBe("land");
  if (!land) throw new Error("Expected land work");
  await fx.reportTrain(land, {
    kind: "landed",
    reason: "Landed 2/2 batches",
    memberResults: [
      { batchId: b1.id, status: "landed", commits: [commit1] },
      { batchId: b3.id, status: "landed", commits: [commit2] },
    ],
  });

  await fx.sql`UPDATE merge_trains SET available_at = now() WHERE id = ${assemble.id}`;
  const rec = await fx.claimTrain();
  expect(rec?.kind).toBe("reconcile");
  if (!rec) throw new Error("Expected reconcile work");
  await fx.reportTrain(rec, {
    kind: "merged",
    memberResults: [
      { batchId: b1.id, status: "landed", commits: [commit1] },
      { batchId: b3.id, status: "landed", commits: [commit2] },
    ],
    mainPipeline,
  });

  const cleanup = await fx.claimTrain();
  expect(cleanup?.kind).toBe("cleanup");
  if (!cleanup) throw new Error("Expected cleanup work");
  await fx.reportTrain(cleanup, { kind: "cleaned" });
  expect(await fx.claimTrain()).toBeNull();

  const listTrains = await fx.app.request(`${base}/trains`, {
    headers: operator,
  });
  expect(
    MergeTrainListSchema.parse(await listTrains.json()).items[0],
  ).toMatchObject({
    id: "MT-1",
    state: "merged",
  });
  for (const [batchId, commit] of [
    [b1.id, commit1],
    [b3.id, commit2],
  ] as const) {
    const res = await fx.app.request(`${base}/${batchId}`, {
      headers: operator,
    });
    expect(MergeStatusSchema.parse(await res.json())).toMatchObject({
      state: "merged",
      commits: [commit],
    });
  }
});

test("auto-bisects a failing multi-batch train and isolates the guilty single batch at K=1", async () => {
  await using fx = await setup();
  const b1 = await fx.submitPr(301);
  const b2 = await fx.submitPr(302);
  for (const expected of [b1, b2]) {
    const work = await fx.claimBatch();
    if (!work) throw new Error("Expected prepare");
    expect(work.id).toBe(expected.id);
    await fx.reportBatch(work, {
      kind: "needs-train",
      baseSha,
      reason: "Eligible",
    });
  }
  const assemble = await fx.claimTrain();
  if (!assemble) throw new Error("Expected assemble");
  await fx.reportTrain(assemble, {
    kind: "assembled",
    baseSha,
    branchName: "merge-train/MT-1-a1",
    trainSha,
    included: [
      { batchId: b1.id, expectedTreeSha: tree1 },
      { batchId: b2.id, expectedTreeSha: tree2 },
    ],
    evicted: [],
  });
  await fx.sql`UPDATE merge_trains SET available_at = now() WHERE id = ${assemble.id}`;
  const verify = await fx.claimTrain();
  if (!verify) throw new Error("Expected verify");
  const bisected = await fx.reportTrain(verify, {
    kind: "ci-failed",
    reason: "verify failed on combined train",
    pipelineUrl: woodpeckerPipelineLink(90).url,
  });
  expect(bisected.state).toBe("bisected");

  const trainsRes = await fx.app.request(`${base}/trains`, {
    headers: operator,
  });
  const trains = MergeTrainListSchema.parse(await trainsRes.json()).items;
  const children = trains.filter((t) => t.parentTrainId === "MT-1");
  expect(children).toHaveLength(2);
  expect(
    children
      .map((t) => t.members[0]?.batchId ?? "")
      .toSorted((a, b) => a.localeCompare(b)),
  ).toEqual([b1.id, b2.id].toSorted((a, b) => a.localeCompare(b)));
});

test("idle single fresh ready batch uses 0s fast-path without spawning a Merge Train", async () => {
  await using fx = await setup();
  const b1 = await fx.submitPr(401);
  const prepare = await fx.claimBatch();
  if (!prepare) throw new Error("Expected prepare");
  await fx.reportBatch(prepare, {
    kind: "ready",
    prepared: { baseSha, treeSha: tree1, stackNumber: null },
  });
  // Train claim leaves the sole fresh ready batch alone for direct fast-path dispatch.
  expect(await fx.claimTrain()).toBeNull();
  const dispatch = await fx.claimBatch();
  expect(dispatch?.kind).toBe("dispatch");
  expect(dispatch?.id).toBe(b1.id);
});
