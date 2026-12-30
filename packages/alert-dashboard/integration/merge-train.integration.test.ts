import {
  MergeClaimResponseSchema,
  MergeListSchema,
  MergeStatusSchema,
} from "@shepherdjerred/ops-model/merge.ts";
import { migrateMerge } from "@shepherdjerred/merge/migrate";
import {
  MergeTrainClaimResponseSchema,
  MergeTrainListSchema,
  MergeTrainStatusSchema,
  type MergeTrainOutcome,
} from "@shepherdjerred/ops-model/merge-train.ts";
import { woodpeckerPipelineLink } from "@shepherdjerred/ops-model/tool-links.ts";
import { expect, test } from "vitest";
import {
  MERGE_BASE_PATH as base,
  MERGE_INTERNAL_PATH as internal,
  MERGE_OPERATOR_HEADERS as operator,
} from "./merge-fixture.ts";
import {
  auth,
  uuid,
  baseSha,
  trainSha,
  tree1,
  tree2,
  commit1,
  commit2,
  mainPipeline,
  setup,
  queueForTrain,
} from "./merge-train-fixture.ts";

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
  const children = trains
    .filter((t) => t.parentTrainId === "MT-1")
    .toSorted((a, b) => a.id.localeCompare(b.id));
  expect(children).toHaveLength(2);
  expect(
    children
      .map((t) => t.members[0]?.batchId ?? "")
      .toSorted((a, b) => a.localeCompare(b)),
  ).toEqual([b1.id, b2.id].toSorted((a, b) => a.localeCompare(b)));

  // Bisect children serialize: first child claims assemble while the sibling waits
  // until the first child lands (preserving speculative overlap without dual CI).
  const firstChild = await fx.claimTrain();
  expect(firstChild).toMatchObject({ id: children[0]?.id, kind: "assemble" });
  const parentCleanup = await fx.claimTrain();
  expect(parentCleanup).toMatchObject({ id: "MT-1", kind: "cleanup" });
  if (!parentCleanup) throw new Error("Expected MT-1 cleanup");
  await fx.reportTrain(parentCleanup, { kind: "cleaned" });
  expect(await fx.claimTrain()).toBeNull();
  if (!firstChild) throw new Error("Expected first bisect child assemble");
  await fx.reportTrain(firstChild, {
    kind: "assembled",
    baseSha,
    branchName: `merge-train/${firstChild.id}-a1`,
    trainSha,
    included: [
      {
        batchId: firstChild.members[0]?.batchId ?? b1.id,
        expectedTreeSha: tree1,
      },
    ],
    evicted: [],
  });
  // While first child is verifying (backoff not elapsed), sibling still waits.
  expect(await fx.claimTrain()).toBeNull();
  await fx.sql`UPDATE merge_trains SET available_at = now() WHERE id = ${firstChild.id}`;
  const firstVerify = await fx.claimTrain();
  expect(firstVerify).toMatchObject({ id: firstChild.id, kind: "verify" });
  if (!firstVerify) throw new Error("Expected first child verify");
  await fx.reportTrain(firstVerify, {
    kind: "verified",
    pipelineUrl: woodpeckerPipelineLink(91).url,
  });
  const firstLand = await fx.claimTrain();
  expect(firstLand).toMatchObject({ id: firstChild.id, kind: "land" });
  if (!firstLand) throw new Error("Expected first child land");
  await fx.reportTrain(firstLand, {
    kind: "landed",
    reason: "Landed bisect left half",
    memberResults: [
      {
        batchId: firstChild.members[0]?.batchId ?? b1.id,
        status: "landed",
        commits: [commit1],
      },
    ],
  });
  // Once first child is landed, sibling immediately claims assemble onto new main.
  const secondChild = await fx.claimTrain();
  expect(secondChild).toMatchObject({ id: children[1]?.id, kind: "assemble" });
});

test("an ejected PR needs action while the rest re-assemble as the same train", async () => {
  await using fx = await setup({ ejectEnabled: true });
  const batches = await queueForTrain(fx, [311, 312, 313]);
  const [first, guilty, last] = batches;
  if (!first || !guilty || !last) throw new Error("Expected three batches");
  const assemble = await fx.claimTrain();
  if (!assemble) throw new Error("Expected assemble");
  expect(assemble.ejectEnabled).toBe(true);
  await fx.reportTrain(assemble, {
    kind: "assembled",
    baseSha,
    branchName: `merge-train/${assemble.id}-a1`,
    trainSha,
    included: batches.map(({ id }) => ({
      batchId: id,
      expectedTreeSha: tree1,
    })),
    evicted: [],
  });
  await fx.sql`UPDATE merge_trains SET available_at = now() WHERE id = ${assemble.id}`;
  const verify = await fx.claimTrain();
  if (!verify) throw new Error("Expected verify");
  const reason = "PR #312 makes check-system-budgets fail";
  await fx.reportTrain(verify, {
    kind: "eject",
    newBaseSha: baseSha,
    evicted: [{ batchId: guilty.id, pr: 312, reason }],
    reason: "Took out #312",
    pipelineUrl: woodpeckerPipelineLink(91).url,
  });

  const again = await fx.claimTrain();
  expect(again).toMatchObject({
    id: assemble.id,
    kind: "assemble",
    attempt: 2,
  });
  expect(
    again?.members
      .filter(({ status }) => status === "included")
      .map(({ batchId }) => batchId),
  ).toEqual([first.id, last.id]);
  const read = async (id: string) => {
    const res = await fx.app.request(`${base}/${id}`, { headers: operator });
    return MergeStatusSchema.parse(await res.json());
  };
  const blocked = await read(guilty.id);
  expect(blocked).toMatchObject({
    state: "needs-action",
    affectedPr: 312,
    reason,
  });
  expect(blocked.trainId).toBeUndefined();
  const kept = await read(first.id);
  expect(kept.trainId).toBe(assemble.id);
  // Nothing was split.
  const trains = await fx.app.request(`${base}/trains`, { headers: operator });
  expect(MergeTrainListSchema.parse(await trains.json()).items).toHaveLength(1);
});

test("an operator can take a batch out of a train only while it waits to assemble", async () => {
  await using fx = await setup();
  const batches = await queueForTrain(fx, [321, 322]);
  const [first, second] = batches;
  if (!first || !second) throw new Error("Expected two batches");
  const cancel = (id: string) =>
    fx.post(`${base}/${id}/cancel`, {
      requestId: uuid(),
      expectedAttempt: 1,
    });
  const readTrain = async () => {
    const res = await fx.app.request(`${base}/trains`, { headers: operator });
    const [train] = MergeTrainListSchema.parse(await res.json()).items;
    return train;
  };

  // The worker holds the train, so its commit may already contain the batch.
  const assemble = await fx.claimTrain();
  if (!assemble) throw new Error("Expected assemble");
  const refused = await cancel(first.id);
  expect(refused.status).toBe(409);
  expect(await refused.text()).toContain("only while the train waits");

  // Main moved: the train waits to assemble again and nobody holds it.
  await fx.reportTrain(assemble, {
    kind: "stale-base",
    newBaseSha: baseSha,
    reason: "Main advanced",
  });
  const accepted = await cancel(first.id);
  expect(accepted.status).toBe(200);
  const cancelled = MergeStatusSchema.parse(await accepted.json());
  expect(cancelled.state).toBe("cancelled");
  expect(cancelled.trainId).toBeUndefined();
  const waiting = await readTrain();
  expect(waiting?.state).toBe("assembling");
  expect(waiting?.members.map(({ status }) => status)).toEqual([
    "aborted",
    "included",
  ]);

  const last = await cancel(second.id);
  expect(last.status).toBe(200);
  expect(await readTrain()).toMatchObject({
    state: "cancelled",
    terminal: true,
  });
  expect(await fx.claimTrain()).toBeNull();
});

test("idle single fresh ready batch uses 0s fast-path without spawning a Merge Train", async () => {
  await using fx = await setup();
  const b1 = await fx.submitPr(401);
  const prepare = await fx.claimBatch();
  if (!prepare) throw new Error("Expected prepare");
  expect(prepare.trainMode).toBe(true);
  expect(prepare.trainFirst).toBeUndefined();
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

test("trainFirst disables v1 single-PR dispatch and immediately forms a 1-PR train with 0s delay when idle", async () => {
  await using fx = await setup({
    trainFirst: true,
    coalesceWindowSeconds: 60,
  });
  const b1 = await fx.submitPr(501);
  const prepare = await fx.claimBatch();
  if (!prepare) throw new Error("Expected prepare");
  expect(prepare.id).toBe(b1.id);
  expect(prepare.trainMode).toBe(true);
  expect(prepare.trainFirst).toBe(true);

  // Even if prepare reports ready, trainFirst holds it out of v1 dispatch.
  await fx.reportBatch(prepare, {
    kind: "ready",
    prepared: { baseSha, treeSha: tree1, stackNumber: null },
  });
  expect(await fx.claimBatch()).toBeNull();

  // Idle single batch forms a 1-PR train immediately despite 60s coalesce window.
  const assemble = await fx.claimTrain();
  expect(assemble?.kind).toBe("assemble");
  expect(assemble?.members.map((m) => m.batchId)).toEqual([b1.id]);
});

test("maxPrsPerTrain caps flattened PR count across atomic stacks without waiting coalesce window", async () => {
  await using fx = await setup({
    trainFirst: true,
    coalesceWindowSeconds: 60,
    maxBatchSize: 6,
    maxPrsPerTrain: 5,
  });
  const s1 = await fx.submitStack([601, 602, 603]);
  const s2 = await fx.submitStack([604, 605]);
  const s3 = await fx.submitStack([606, 607]);

  for (const expected of [s1, s2, s3]) {
    const work = await fx.claimBatch();
    if (!work) throw new Error("Expected prepare");
    expect(work.id).toBe(expected.id);
    await fx.reportBatch(work, {
      kind: "needs-train",
      baseSha,
      reason: "Eligible for Merge Train",
    });
  }

  // First train hits maxPrsPerTrain=5 across [s1, s2] and coalesces immediately.
  const first = await fx.claimTrain();
  expect(first?.kind).toBe("assemble");
  expect(first?.members.map((m) => m.batchId)).toEqual([s1.id, s2.id]);

  // s3 remains unassigned in queue waiting for the next train.
  const s3Res = await fx.app.request(`${base}/${s3.id}`, { headers: operator });
  const s3Status = MergeStatusSchema.parse(await s3Res.json());
  expect(s3Status.trainId).toBeUndefined();
});

test("priority-0 incident recovery train preempts routine trains and revokes cleanly if incident closes", async () => {
  const open = new Set(["INC-9"]);
  await using fx = await setup(
    { trainFirst: true, coalesceWindowSeconds: 60 },
    { activeIncident: (id, pr) => Promise.resolve(open.has(id) && pr === 702) },
  );

  // Prepare and verify a routine train so it is sitting in `ready`.
  const routine = await fx.submitPr(701);
  const routinePrep = await fx.claimBatch();
  if (!routinePrep) throw new Error("Expected routine prepare");
  await fx.reportBatch(routinePrep, {
    kind: "needs-train",
    baseSha,
    reason: "Eligible",
  });
  const routineAssemble = await fx.claimTrain();
  if (!routineAssemble) throw new Error("Expected routine assemble");
  await fx.reportTrain(routineAssemble, {
    kind: "assembled",
    baseSha,
    branchName: "merge-train/MT-1-a1",
    trainSha,
    included: [{ batchId: routine.id, expectedTreeSha: tree1 }],
    evicted: [],
  });
  await fx.sql`UPDATE merge_trains SET available_at = now() WHERE id = ${routineAssemble.id}`;
  const routineVerify = await fx.claimTrain();
  if (!routineVerify) throw new Error("Expected routine verify");
  await fx.reportTrain(routineVerify, {
    kind: "verified",
    pipelineUrl: woodpeckerPipelineLink(91).url,
  });

  // Submit an incident recovery PR while the routine train is ready to land.
  const recovery = await fx.submitPr(702, "INC-9");
  const recoveryPrep = await fx.claimBatch();
  if (!recoveryPrep) throw new Error("Expected recovery prepare");
  expect(recoveryPrep.id).toBe(recovery.id);
  expect(recoveryPrep.trainMode).toBe(true);
  expect(recoveryPrep.trainFirst).toBe(true);
  expect(recoveryPrep.recovery?.incidentId).toBe("INC-9");
  await fx.reportBatch(recoveryPrep, {
    kind: "ready",
    prepared: { baseSha, treeSha: tree2, stackNumber: null },
  });

  // Under trainFirst, even a ready incident batch must NOT use v1 dispatch.
  expect(await fx.claimBatch()).toBeNull();

  // Recovery train coalesces immediately and is claimed AHEAD of ready routine train MT-1.
  const recAssemble = await fx.claimTrain();
  expect(recAssemble?.kind).toBe("assemble");
  expect(recAssemble?.incidentId).toBe("INC-9");
  expect(recAssemble?.members.map((m) => m.batchId)).toEqual([recovery.id]);
  if (!recAssemble) throw new Error("Expected recovery assemble");

  await fx.reportTrain(recAssemble, {
    kind: "assembled",
    baseSha,
    branchName: "merge-train/MT-2-a1",
    trainSha,
    included: [{ batchId: recovery.id, expectedTreeSha: tree2 }],
    evicted: [],
  });
  await fx.sql`UPDATE merge_trains SET available_at = now() WHERE id = ${recAssemble.id}`;
  const recVerify = await fx.claimTrain();
  expect(recVerify?.id).toBe(recAssemble.id);
  expect(recVerify?.kind).toBe("verify");
  expect(recVerify?.incidentId).toBe("INC-9");
  if (!recVerify) throw new Error("Expected recovery verify");
  await fx.reportTrain(recVerify, {
    kind: "verified",
    pipelineUrl: woodpeckerPipelineLink(92).url,
  });

  // Close the incident before landing: trainClaim cancels the recovery train
  // and moves its batch to needs-action without landing.
  open.clear();
  expect(await fx.claimTrain()).toBeNull();

  const cancelledRes = await fx.app.request(
    `${base}/trains/${recAssemble.id}`,
    { headers: operator },
  );
  const cancelledTrain = MergeTrainStatusSchema.parse(
    await cancelledRes.json(),
  );
  expect(cancelledTrain.state).toBe("cancelled");
  expect(cancelledTrain.reason).toBe(
    "Incident authorization is no longer valid",
  );

  const revokedRes = await fx.app.request(`${base}/${recovery.id}`, {
    headers: operator,
  });
  const revokedBatch = MergeStatusSchema.parse(await revokedRes.json());
  expect(revokedBatch.state).toBe("needs-action");
  expect(revokedBatch.trainId).toBeUndefined();
  expect(revokedBatch.trainEligibleBaseSha).toBeUndefined();

  // Operator can cancel the revoked batch now that trainId is cleared.
  const cancelRes = await fx.post(`${base}/${recovery.id}/cancel`, {
    requestId: uuid(),
    expectedAttempt: 1,
  });
  expect(cancelRes.status).toBe(200);

  // Routine train MT-1 is now unblocked to land ahead of MT-2's branch cleanup.
  const routineLand = await fx.claimTrain();
  expect(routineLand?.id).toBe(routineAssemble.id);
  expect(routineLand?.kind).toBe("land");
});

test("invalid incident authorization at coalesce time marks recovery batch needs-action without creating a train", async () => {
  const open = new Set(["INC-10"]);
  await using fx = await setup(
    { trainFirst: true, coalesceWindowSeconds: 60 },
    { activeIncident: (id, pr) => Promise.resolve(open.has(id) && pr === 801) },
  );

  const recovery = await fx.submitPr(801, "INC-10");
  const prep = await fx.claimBatch();
  if (!prep) throw new Error("Expected prepare");
  await fx.reportBatch(prep, {
    kind: "needs-train",
    baseSha,
    reason: "Eligible",
  });

  open.clear();
  expect(await fx.claimTrain()).toBeNull();

  const batchRes = await fx.app.request(`${base}/${recovery.id}`, {
    headers: operator,
  });
  const batchStatus = MergeStatusSchema.parse(await batchRes.json());
  expect(batchStatus.state).toBe("needs-action");
  expect(batchStatus.reason).toBe(
    "Incident authorization is no longer valid. Cancel and submit normally.",
  );

  const trainsRes = await fx.app.request(`${base}/trains`, {
    headers: operator,
  });
  expect(MergeTrainListSchema.parse(await trainsRes.json()).items).toEqual([]);
});

test("valid priority-0 recovery train lands with incidentId ahead of routine trains", async () => {
  await using fx = await setup(
    { trainFirst: true, coalesceWindowSeconds: 60 },
    {
      activeIncident: (id, pr) =>
        Promise.resolve(id === "INC-11" && pr === 901),
    },
  );

  const recovery = await fx.submitPr(901, "INC-11");
  const prep = await fx.claimBatch();
  if (!prep) throw new Error("Expected prepare");
  await fx.reportBatch(prep, {
    kind: "needs-train",
    baseSha,
    reason: "Eligible",
  });

  const assemble = await fx.claimTrain();
  expect(assemble?.kind).toBe("assemble");
  expect(assemble?.incidentId).toBe("INC-11");
  if (!assemble) throw new Error("Expected assemble");
  await fx.reportTrain(assemble, {
    kind: "assembled",
    baseSha,
    branchName: "merge-train/MT-1-a1",
    trainSha,
    included: [{ batchId: recovery.id, expectedTreeSha: tree1 }],
    evicted: [],
  });
  await fx.sql`UPDATE merge_trains SET available_at = now() WHERE id = ${assemble.id}`;
  const verify = await fx.claimTrain();
  if (!verify) throw new Error("Expected verify");
  await fx.reportTrain(verify, {
    kind: "verified",
    pipelineUrl: woodpeckerPipelineLink(93).url,
  });

  const land = await fx.claimTrain();
  expect(land?.kind).toBe("land");
  expect(land?.incidentId).toBe("INC-11");
  if (!land) throw new Error("Expected land");
  await fx.reportTrain(land, {
    kind: "landed",
    reason: "Landed recovery train",
    memberResults: [
      { batchId: recovery.id, status: "landed", commits: [commit1] },
    ],
  });
  await fx.sql`UPDATE merge_trains SET available_at = now() WHERE id = ${assemble.id}`;
  const reconcile = await fx.claimTrain();
  expect(reconcile?.kind).toBe("reconcile");
  expect(reconcile?.incidentId).toBe("INC-11");
  if (!reconcile) throw new Error("Expected reconcile");
  await fx.reportTrain(reconcile, {
    kind: "merged",
    memberResults: [
      { batchId: recovery.id, status: "landed", commits: [commit1] },
    ],
    mainPipeline,
  });

  const finalRes = await fx.app.request(`${base}/${recovery.id}`, {
    headers: operator,
  });
  expect(MergeStatusSchema.parse(await finalRes.json())).toMatchObject({
    state: "merged",
    incidentId: "INC-11",
    commits: [commit1],
  });
});

test("requeues pairwise-conflict evictions into the next train instead of needs-action", async () => {
  const fx = await setup({ trainFirst: true, coalesceWindowSeconds: 0 });
  const b1 = await fx.submitPr(301);
  const b2 = await fx.submitPr(302);
  for (const _ of [b1, b2]) {
    const work = await fx.claimBatch();
    if (!work) throw new Error("Expected prepare work");
    await fx.reportBatch(work, {
      kind: "needs-train",
      baseSha,
      reason: "Behind main; eligible for Merge Train",
    });
  }

  const assemble1 = await fx.claimTrain();
  expect(assemble1?.kind).toBe("assemble");
  expect(assemble1?.members.map((m) => m.batchId)).toEqual([b1.id, b2.id]);
  if (!assemble1) throw new Error("Expected assemble1");

  await fx.reportTrain(assemble1, {
    kind: "assembled",
    baseSha,
    branchName: "merge-train/MT-1-a1",
    trainSha,
    included: [{ batchId: b1.id, expectedTreeSha: tree1 }],
    evicted: [
      {
        batchId: b2.id,
        pr: 302,
        reason:
          "Deferred to next Merge Train: PR #302 conflicted with an earlier PR in MT-1 (still mergeable against main).",
        requeue: true,
      },
    ],
  });

  // Deferred batch stays queued (not needs-action), detached from MT-1, and eligible for MT-2.
  const deferredRes = await fx.app.request(`${base}/${b2.id}`, {
    headers: operator,
  });
  const deferred = MergeStatusSchema.parse(await deferredRes.json());
  expect(deferred).toMatchObject({
    state: "queued",
    trainEligibleBaseSha: baseSha,
    reason: expect.stringContaining("Deferred to next Merge Train"),
  });
  expect(deferred.trainId).toBeUndefined();
  expect(deferred.affectedPr).toBeUndefined();

  // While MT-1 is still verifying, b2 does not spawn an overlapping train.
  expect(await fx.claimTrain()).toBeNull();

  // Once MT-1 lands, b2 automatically coalesces into MT-2.
  await fx.sql`UPDATE merge_trains SET available_at = now() WHERE id = ${assemble1.id}`;
  const verify1 = await fx.claimTrain();
  if (!verify1) throw new Error("Expected verify1");
  await fx.reportTrain(verify1, {
    kind: "verified",
    pipelineUrl: woodpeckerPipelineLink(94).url,
  });
  const land1 = await fx.claimTrain();
  if (!land1) throw new Error("Expected land1");
  await fx.reportTrain(land1, {
    kind: "landed",
    reason: "Landed 1/1 batch",
    memberResults: [{ batchId: b1.id, status: "landed", commits: [commit1] }],
  });

  const assemble2 = await fx.claimTrain();
  expect(assemble2?.kind).toBe("assemble");
  expect(assemble2?.members.map((m) => m.batchId)).toEqual([b2.id]);
});

test("internal bot-retry endpoint retries an evicted single-PR batch once and enforces strict cap of 1", async () => {
  const fx = await setup();
  const submitted = await fx.submitPr(401);
  const work = await fx.claimBatch();
  if (!work) throw new Error("Expected batch work");
  const blocked = await fx.reportBatch(work, {
    kind: "needs-action",
    reason: `PR #401 at ${submitted.members[0]?.headSha ?? ""} needs parent ${baseSha}.`,
    affectedPr: 401,
  });
  expect(blocked.state).toBe("needs-action");
  expect(blocked.attempt).toBe(1);

  // Worker can inspect the batch read-only before deciding to rebase.
  const batchRes = await fx.app.request(`${internal}/batches/${submitted.id}`, {
    headers: auth,
  });
  expect(batchRes.status).toBe(200);
  expect(MergeStatusSchema.parse(await batchRes.json())).toMatchObject({
    id: submitted.id,
    attempt: 1,
    state: "needs-action",
  });

  const previousHeadSha = submitted.members[0]?.headSha ?? "";
  const updatedHeadSha = "9".repeat(40);

  // Durable checkpoint before GitHub write surfaces the batch on /claim for reconciliation.
  const cpRes = await fx.post(
    `${internal}/bot-rebase-checkpoint`,
    {
      requestId: uuid(),
      id: submitted.id,
      pr: 401,
      previousHeadSha,
      expectedUpdateFromSha: previousHeadSha,
      action: "start",
    },
    auth,
  );
  expect(cpRes.status).toBe(200);
  expect(
    MergeStatusSchema.parse(await cpRes.json()).botRebasePending,
  ).toMatchObject({
    pr: 401,
    previousHeadSha,
    expectedUpdateFromSha: previousHeadSha,
  });

  const claimRes = await fx.post(
    `${internal}/claim`,
    { requestId: uuid() },
    auth,
  );
  expect(claimRes.status).toBe(200);
  const claimBody = MergeClaimResponseSchema.parse(await claimRes.json());
  expect(claimBody.work).toBeNull();
  expect(claimBody.pendingBotRebases?.map((entry) => entry.id)).toEqual([
    submitted.id,
  ]);

  // Unchanged head SHA is rejected (400) so an unfinished update never consumes attempt 1.
  const unchangedRes = await fx.post(
    `${internal}/bot-retry`,
    {
      requestId: uuid(),
      id: submitted.id,
      pr: 401,
      previousHeadSha,
      headSha: previousHeadSha,
    },
    auth,
  );
  expect(unchangedRes.status).toBe(400);

  const retryRes = await fx.post(
    `${internal}/bot-retry`,
    {
      requestId: uuid(),
      id: submitted.id,
      pr: 401,
      previousHeadSha,
      headSha: updatedHeadSha,
    },
    auth,
  );
  expect(retryRes.status).toBe(200);
  const retried = MergeStatusSchema.parse(await retryRes.json());
  expect(retried).toMatchObject({
    id: submitted.id,
    attempt: 2,
    state: "queued",
    members: [{ pr: 401, headSha: updatedHeadSha }],
  });
  expect(retried.botRebasePending).toBeUndefined();

  // Fail attempt 2 and verify a second bot-retry is strictly rejected (409).
  const work2 = await fx.claimBatch();
  if (!work2) throw new Error("Expected second batch work");
  await fx.reportBatch(work2, {
    kind: "needs-action",
    reason: `PR #401 at ${updatedHeadSha} needs parent ${baseSha}.`,
    affectedPr: 401,
  });
  const secondRetryRes = await fx.post(
    `${internal}/bot-retry`,
    {
      requestId: uuid(),
      id: submitted.id,
      pr: 401,
      previousHeadSha: updatedHeadSha,
      headSha: "8".repeat(40),
    },
    auth,
  );
  expect(secondRetryRes.status).toBe(409);
});

test("an unexpected PR head settles the bot rebase with a reason and refuses any later bot-retry", async () => {
  const fx = await setup();
  const submitted = await fx.submitPr(402);
  const work = await fx.claimBatch();
  if (!work) throw new Error("Expected batch work");
  const previousHeadSha = submitted.members[0]?.headSha ?? "";
  await fx.reportBatch(work, {
    kind: "needs-action",
    reason: `PR #402 at ${previousHeadSha} needs parent ${baseSha}.`,
    affectedPr: 402,
  });
  const target = { id: submitted.id, pr: 402, previousHeadSha };
  for (const action of ["start", "unexpected-head"]) {
    const response = await fx.post(
      `${internal}/bot-rebase-checkpoint`,
      {
        requestId: uuid(),
        ...target,
        expectedUpdateFromSha: previousHeadSha,
        action,
      },
      auth,
    );
    expect(response.status).toBe(200);
  }

  const batchRes = await fx.app.request(`${internal}/batches/${submitted.id}`, {
    headers: auth,
  });
  const settled = MergeStatusSchema.parse(await batchRes.json());
  expect(settled).toMatchObject({ state: "needs-action", attempt: 1 });
  expect(settled.botRebasePending).toBeUndefined();
  expect(settled.reason).toContain("Review the new commits");

  const retryRes = await fx.post(
    `${internal}/bot-retry`,
    { requestId: uuid(), ...target, headSha: "9".repeat(40) },
    auth,
  );
  expect(retryRes.status).toBe(409);
});

test("merged with superseded mainPipeline yields needsAction: false, exposes internal trains list, and migration 003 clears legacy rows (AI-2042)", async () => {
  await using fx = await setup({ trainFirst: true, coalesceWindowSeconds: 0 });
  const b1 = await fx.submitPr(951);
  const prep = await fx.claimBatch();
  if (!prep) throw new Error("Expected prepare");
  await fx.reportBatch(prep, {
    kind: "needs-train",
    baseSha,
    reason: "Eligible",
  });
  const assemble = await fx.claimTrain();
  if (!assemble) throw new Error("Expected assemble");
  await fx.reportTrain(assemble, {
    kind: "assembled",
    baseSha,
    branchName: "merge-train/MT-1-a1",
    trainSha,
    included: [{ batchId: b1.id, expectedTreeSha: tree1 }],
    evicted: [],
  });
  await fx.sql`UPDATE merge_trains SET available_at = now() WHERE id = ${assemble.id}`;
  const verify = await fx.claimTrain();
  if (!verify) throw new Error("Expected verify");
  await fx.reportTrain(verify, {
    kind: "verified",
    pipelineUrl: woodpeckerPipelineLink(95).url,
  });
  const land = await fx.claimTrain();
  if (!land) throw new Error("Expected land");
  await fx.reportTrain(land, {
    kind: "landed",
    reason: "Landed 1/1 batch",
    memberResults: [{ batchId: b1.id, status: "landed", commits: [commit1] }],
  });
  await fx.sql`UPDATE merge_trains SET available_at = now() WHERE id = ${assemble.id}`;
  const reconcile = await fx.claimTrain();
  if (!reconcile) throw new Error("Expected reconcile");

  const supersededPipeline = {
    id: 96,
    url: woodpeckerPipelineLink(96).url,
    status: "superseded" as const,
    duplicateCount: 0,
    urls: [woodpeckerPipelineLink(96).url],
    reason: "Exact push interrupted with a later main push present.",
  };
  const mergedTrain = await fx.reportTrain(reconcile, {
    kind: "merged",
    memberResults: [{ batchId: b1.id, status: "landed", commits: [commit1] }],
    mainPipeline: supersededPipeline,
  });
  expect(mergedTrain.state).toBe("merged");
  expect(mergedTrain.needsAction).toBe(false);

  const batchRes = await fx.app.request(`${base}/${b1.id}`, {
    headers: operator,
  });
  const mergedBatch = MergeStatusSchema.parse(await batchRes.json());
  expect(mergedBatch.state).toBe("merged");
  expect(mergedBatch.needsAction).toBe(false);

  const needsActionListRes = await fx.app.request(`${base}?needsAction=true`, {
    headers: operator,
  });
  expect(MergeListSchema.parse(await needsActionListRes.json()).items).toEqual(
    [],
  );

  // Worker-authenticated internal trains endpoint lists the train and rejects missing auth.
  await expect(fx.app.request(`${internal}/trains`)).resolves.toMatchObject({
    status: 401,
  });
  const internalTrainsRes = await fx.app.request(`${internal}/trains`, {
    headers: auth,
  });
  expect(internalTrainsRes.status).toBe(200);
  expect(
    MergeTrainListSchema.parse(await internalTrainsRes.json()).items[0],
  ).toMatchObject({
    id: assemble.id,
    state: "merged",
    needsAction: false,
  });

  // Also create a second batch with a genuinely failed mainPipeline to confirm migration preserves it.
  const b2 = await fx.submitPr(952);
  const prep2 = await fx.claimBatch();
  if (!prep2) throw new Error("Expected prepare2");
  await fx.reportBatch(prep2, {
    kind: "needs-train",
    baseSha,
    reason: "Eligible",
  });
  const assemble2 = await fx.claimTrain();
  if (!assemble2) throw new Error("Expected assemble2");
  await fx.reportTrain(assemble2, {
    kind: "assembled",
    baseSha,
    branchName: "merge-train/MT-2-a1",
    trainSha,
    included: [{ batchId: b2.id, expectedTreeSha: tree2 }],
    evicted: [],
  });
  await fx.sql`UPDATE merge_trains SET available_at = now() WHERE id = ${assemble2.id}`;
  const verify2 = await fx.claimTrain();
  if (!verify2) throw new Error("Expected verify2");
  await fx.reportTrain(verify2, {
    kind: "verified",
    pipelineUrl: woodpeckerPipelineLink(97).url,
  });
  const land2 = await fx.claimTrain();
  if (!land2) throw new Error("Expected land2");
  await fx.reportTrain(land2, {
    kind: "landed",
    reason: "Landed 1/1 batch",
    memberResults: [{ batchId: b2.id, status: "landed", commits: [commit2] }],
  });
  await fx.sql`UPDATE merge_trains SET available_at = now() WHERE id = ${assemble2.id}`;
  const reconcile2 = await fx.claimTrain();
  if (!reconcile2) throw new Error("Expected reconcile2");
  const failedTrain = await fx.reportTrain(reconcile2, {
    kind: "merged",
    memberResults: [{ batchId: b2.id, status: "landed", commits: [commit2] }],
    mainPipeline: {
      id: 98,
      url: woodpeckerPipelineLink(98).url,
      status: "failed",
      duplicateCount: 0,
      urls: [woodpeckerPipelineLink(98).url],
      reason: "Main CI failed",
    },
  });
  expect(failedTrain.needsAction).toBe(true);

  // Simulate legacy pre-AI-2042 rows that still had needsAction: true on merged+superseded.
  await fx.sql`
    UPDATE merge_batches
    SET snapshot = jsonb_set(snapshot, '{needsAction}', 'true'::jsonb)
    WHERE id = ${b1.id}`;
  await fx.sql`
    UPDATE merge_trains
    SET snapshot = jsonb_set(snapshot, '{needsAction}', 'true'::jsonb)
    WHERE id = ${assemble.id}`;

  // Running migrateMerge clears legacy superseded rows idempotently and preserves genuine failed rows.
  await migrateMerge(fx.sql);
  await migrateMerge(fx.sql);

  const afterBatchRes = await fx.app.request(`${base}/${b1.id}`, {
    headers: operator,
  });
  expect(MergeStatusSchema.parse(await afterBatchRes.json()).needsAction).toBe(
    false,
  );
  const afterTrainRes = await fx.app.request(`${base}/trains/${assemble.id}`, {
    headers: operator,
  });
  expect(
    MergeTrainStatusSchema.parse(await afterTrainRes.json()).needsAction,
  ).toBe(false);

  const failedBatchRes = await fx.app.request(`${base}/${b2.id}`, {
    headers: operator,
  });
  expect(MergeStatusSchema.parse(await failedBatchRes.json()).needsAction).toBe(
    true,
  );
  const failedTrainRes = await fx.app.request(
    `${base}/trains/${assemble2.id}`,
    { headers: operator },
  );
  expect(
    MergeTrainStatusSchema.parse(await failedTrainRes.json()).needsAction,
  ).toBe(true);
});

async function landWithOneRejected(fx: Awaited<ReturnType<typeof setup>>) {
  const landedBatch = await fx.submitPr(601);
  const rejectedBatch = await fx.submitPr(602);
  for (const _ of [landedBatch, rejectedBatch]) {
    const work = await fx.claimBatch();
    if (!work) throw new Error("Expected prepare work");
    await fx.reportBatch(work, {
      kind: "needs-train",
      baseSha,
      reason: "Behind main; eligible for Merge Train",
    });
  }
  const assemble = await fx.claimTrain();
  if (!assemble) throw new Error("Expected assemble work");
  await fx.reportTrain(assemble, {
    kind: "assembled",
    baseSha,
    branchName: "merge-train/MT-1-a1",
    trainSha,
    included: [
      { batchId: landedBatch.id, expectedTreeSha: tree1 },
      { batchId: rejectedBatch.id, expectedTreeSha: tree2 },
    ],
    evicted: [],
  });
  await fx.sql`UPDATE merge_trains SET available_at = now() WHERE id = ${assemble.id}`;
  const verify = await fx.claimTrain();
  if (!verify) throw new Error("Expected verify work");
  await fx.reportTrain(verify, {
    kind: "verified",
    pipelineUrl: woodpeckerPipelineLink(95).url,
  });
  const land = await fx.claimTrain();
  if (!land) throw new Error("Expected land work");
  const memberResults: Extract<
    MergeTrainOutcome,
    { kind: "landed" }
  >["memberResults"] = [
    { batchId: landedBatch.id, status: "landed", commits: [commit1] },
    {
      batchId: rejectedBatch.id,
      status: "needs_action",
      commits: [],
      reason: "GitHub refused the merge",
    },
  ];
  await fx.reportTrain(land, {
    kind: "landed",
    reason: "Landed 1/2 batches",
    memberResults,
  });

  async function readBatch(id: string) {
    const res = await fx.app.request(`${base}/${id}`, { headers: operator });
    return MergeStatusSchema.parse(await res.json());
  }

  return {
    rejected: await readBatch(rejectedBatch.id),
    readBatch,
    confirmMain: async () => {
      await fx.sql`UPDATE merge_trains SET available_at = now() WHERE id = ${assemble.id}`;
      const reconcile = await fx.claimTrain();
      expect(reconcile).toMatchObject({ id: assemble.id, kind: "reconcile" });
      if (!reconcile) throw new Error("Expected reconcile work");
      await fx.reportTrain(reconcile, {
        kind: "merged",
        memberResults,
        mainPipeline,
      });
      expect(await readBatch(landedBatch.id)).toMatchObject({
        state: "merged",
      });
    },
  };
}

test("main proof does not reopen a rejected batch that was cancelled and resubmitted", async () => {
  await using fx = await setup({ trainFirst: true });
  const { rejected, readBatch, confirmMain } = await landWithOneRejected(fx);
  expect(rejected.state).toBe("needs-action");
  const cancel = await fx.post(`${base}/${rejected.id}/cancel`, {
    requestId: uuid(),
    expectedAttempt: rejected.attempt,
  });
  expect(cancel.status).toBe(200);
  const stack = await fx.submitStack([602, 603]);

  await confirmMain();

  expect(await readBatch(rejected.id)).toMatchObject({
    state: "cancelled",
    terminal: true,
  });
  expect(await readBatch(stack.id)).toMatchObject({ state: "queued" });
});

test("main proof does not block a rejected batch that was already retried", async () => {
  await using fx = await setup({ trainFirst: true });
  const { rejected, readBatch, confirmMain } = await landWithOneRejected(fx);
  const retry = await fx.post(`${base}/${rejected.id}/retry`, {
    requestId: uuid(),
    expectedAttempt: rejected.attempt,
  });
  expect(retry.status).toBe(200);

  await confirmMain();

  expect(await readBatch(rejected.id)).toMatchObject({
    state: "queued",
    attempt: rejected.attempt + 1,
    reason: null,
  });
});

async function seedFailedMergedTrain(
  fx: Awaited<ReturnType<typeof setup>>,
  options: {
    pr: number;
    commit: string;
    verifyPipelineId: number;
    mainPipelineId: number;
    cleanBranch?: boolean;
  },
) {
  const [batch] = await queueForTrain(fx, [options.pr]);
  if (!batch) throw new Error("Expected batch");
  const assemble = await fx.claimTrain();
  if (!assemble) throw new Error("Expected assemble");
  await fx.reportTrain(assemble, {
    kind: "assembled",
    baseSha: "1".repeat(40),
    branchName: `merge-train/${assemble.id}-a1`,
    trainSha: "2".repeat(40),
    included: [{ batchId: batch.id, expectedTreeSha: "3".repeat(40) }],
    evicted: [],
  });
  await fx.sql`UPDATE merge_trains SET available_at = now() WHERE id = ${assemble.id}`;
  const verify = await fx.claimTrain();
  if (!verify) throw new Error("Expected verify");
  await fx.reportTrain(verify, {
    kind: "verified",
    pipelineUrl: woodpeckerPipelineLink(options.verifyPipelineId).url,
  });
  const land = await fx.claimTrain();
  if (!land) throw new Error("Expected land");
  await fx.reportTrain(land, {
    kind: "landed",
    reason: "Waiting for main proof",
    memberResults: [
      { batchId: batch.id, status: "landed", commits: [options.commit] },
    ],
  });
  await fx.sql`UPDATE merge_trains SET available_at = now() WHERE id = ${assemble.id}`;
  const reconcile = await fx.claimTrain();
  if (!reconcile) throw new Error("Expected reconcile");
  const failed = await fx.reportTrain(reconcile, {
    kind: "merged",
    memberResults: [
      { batchId: batch.id, status: "landed", commits: [options.commit] },
    ],
    mainPipeline: {
      id: options.mainPipelineId,
      url: woodpeckerPipelineLink(options.mainPipelineId).url,
      urls: [woodpeckerPipelineLink(options.mainPipelineId).url],
      status: "failed",
      duplicateCount: 0,
      reason: "Exact main push did not finish successfully (failure)",
    },
  });
  if (options.cleanBranch === true) {
    await fx.sql`UPDATE merge_trains SET branch_cleaned = true WHERE id = ${assemble.id}`;
  }
  return { batch, train: failed };
}

test("stale failed merged trains are surfaced bounded on train/claim and clear landed member batches via train/covered-main", async () => {
  await using fx = await setup({ trainFirst: true });
  const { batch, train: failed } = await seedFailedMergedTrain(fx, {
    pr: 701,
    commit: "7".repeat(40),
    verifyPipelineId: 700,
    mainPipelineId: 701,
  });
  expect(failed.needsAction).toBe(true);

  // Without capability header, staleMainProofs is omitted.
  const legacyRes = await fx.post(
    `${internal}/train/claim`,
    { requestId: uuid() },
    auth,
  );
  expect(legacyRes.status).toBe(200);
  expect(
    MergeTrainClaimResponseSchema.parse(await legacyRes.json()).staleMainProofs,
  ).toBeUndefined();

  // With capability header, the failed merged train is returned.
  const capableRes = await fx.post(
    `${internal}/train/claim`,
    { requestId: uuid() },
    { ...auth, "X-Merge-Capabilities": "stale-main-proofs" },
  );
  expect(capableRes.status).toBe(200);
  expect(
    MergeTrainClaimResponseSchema.parse(
      await capableRes.json(),
    ).staleMainProofs?.map((item) => item.id),
  ).toEqual([failed.id]);

  // Marking the train covered clears both the train and its landed member batch while preserving failure evidence.
  const coveredBy = {
    id: 710,
    url: woodpeckerPipelineLink(710).url,
    commit: "8".repeat(40),
  };
  const coverRes = await fx.post(
    `${internal}/train/covered-main`,
    { requestId: uuid(), id: failed.id, coveredBy },
    auth,
  );
  expect(coverRes.status).toBe(200);
  const coveredTrain = MergeTrainStatusSchema.parse(await coverRes.json());
  expect(coveredTrain.needsAction).toBe(false);
  expect(coveredTrain.mainPipeline).toMatchObject({
    id: 701,
    status: "covered-by-later-main",
    coveredBy,
  });

  const batchRes = await fx.app.request(`${base}/${batch.id}`, {
    headers: operator,
  });
  const coveredBatch = MergeStatusSchema.parse(await batchRes.json());
  expect(coveredBatch.needsAction).toBe(false);
  expect(coveredBatch.mainPipeline).toMatchObject({
    id: 701,
    status: "covered-by-later-main",
    coveredBy,
  });
});

test("stale failed merged trains rotate across train/claim ticks when oldest rows remain uncovered", async () => {
  await using fx = await setup({ trainFirst: true });
  const trainIds: string[] = [];
  for (let i = 0; i < 6; i++) {
    const { train } = await seedFailedMergedTrain(fx, {
      pr: 750 + i,
      commit: String(750 + i).padStart(40, "a"),
      verifyPipelineId: 750 + i,
      mainPipelineId: 800 + i,
      cleanBranch: true,
    });
    trainIds.push(train.id);
  }

  const headers = { ...auth, "X-Merge-Capabilities": "stale-main-proofs" };
  const claimPage = async () => {
    const res = await fx.post(
      `${internal}/train/claim`,
      { requestId: uuid() },
      headers,
    );
    expect(res.status).toBe(200);
    return MergeTrainClaimResponseSchema.parse(
      await res.json(),
    ).staleMainProofs?.map((item) => item.id);
  };

  expect(await claimPage()).toEqual(trainIds.slice(0, 5));
  expect(await claimPage()).toEqual([trainIds[5]]);
  expect(await claimPage()).toEqual(trainIds.slice(0, 5));
});
