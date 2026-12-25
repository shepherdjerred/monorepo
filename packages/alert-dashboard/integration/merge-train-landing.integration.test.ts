import { expect, test } from "vitest";
import { MERGE_BASE_PATH as base } from "./merge-fixture.ts";
import {
  uuid,
  baseSha,
  trainSha,
  tree1,
  tree2,
  setup,
  queueForTrain,
} from "./merge-train-fixture.ts";

/** Two verified batches with an open land claim. */
async function startLanding(
  fx: Awaited<ReturnType<typeof setup>>,
  query?: string,
) {
  const first = await fx.submitPr(701);
  const second = await fx.submitPr(702);
  for (const _ of [first, second]) {
    const prepare = await fx.claimBatch();
    if (!prepare) throw new Error("Expected prepare work");
    await fx.reportBatch(prepare, {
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
      { batchId: first.id, expectedTreeSha: tree1 },
      { batchId: second.id, expectedTreeSha: tree2 },
    ],
    evicted: [],
  });
  await fx.expireLease(assemble.id);
  const verify = await fx.claimTrain();
  if (!verify) throw new Error("Expected verify work");
  await fx.reportTrain(verify, { kind: "verified" });
  const land = await fx.claimTrain(query);
  if (land?.kind !== "land") throw new Error("Expected land work");
  return { first, second, land };
}

test("a lost landing proves which batches were never sent and keeps the final result bound to its claim", async () => {
  await using fx = await setup({ trainFirst: true });
  const { first, second, land } = await startLanding(fx);
  expect(land.undispatched).toBeUndefined();

  // A request ID without its dispatch record is refused.
  expect(await fx.reportDispatch(land, first.id, uuid())).toBe(409);
  expect(await fx.reportDispatch(land, first.id)).toBe(200);

  // The worker dies between the record and GitHub's reply.
  await fx.expireLease(land.id);
  const lost = await fx.claimTrain();
  expect(lost).toMatchObject({
    kind: "reconcile",
    undispatched: [second.id],
    members: [{ githubRequestId: null }, { githubRequestId: null }],
  });
  if (!lost) throw new Error("Expected reconcile work");

  // The late lander cannot send anything more, nor store its result.
  expect(await fx.reportDispatch(land, second.id)).toBe(409);

  await fx.reportTrain(lost, { kind: "unknown", reason: "No request ID" });
  expect(await fx.claimBatch()).toBeNull();
  await fx.expireLease(land.id);
  const held = await fx.claimTrain();
  expect(held).toMatchObject({
    id: land.id,
    kind: "reconcile",
    undispatched: [second.id],
  });
});

test("a lost landing says nothing about batches that left the train before it assembled", async () => {
  await using fx = await setup({ ejectEnabled: true });
  const batches = await queueForTrain(fx, [711, 712, 713]);
  const [cancelled, ejected, last] = batches;
  if (!cancelled || !ejected || !last) throw new Error("Expected three");
  const verifyWith = async (aboard: readonly { id: string }[]) => {
    const assemble = await fx.claimTrain();
    if (assemble?.kind !== "assemble") throw new Error("Expected assemble");
    await fx.reportTrain(assemble, {
      kind: "assembled",
      baseSha,
      branchName: `merge-train/${assemble.id}-a${String(assemble.attempt)}`,
      trainSha,
      included: aboard.map(({ id }) => ({
        batchId: id,
        expectedTreeSha: tree1,
      })),
      evicted: [],
    });
    await fx.expireLease(assemble.id);
    const verify = await fx.claimTrain();
    if (verify?.kind !== "verify") throw new Error("Expected verify");
    return verify;
  };
  await fx.reportTrain(await verifyWith(batches), {
    kind: "eject",
    newBaseSha: baseSha,
    evicted: [{ batchId: ejected.id, pr: 712, reason: "Breaks jscpd" }],
    reason: "Took out #712",
  });
  const cancel = await fx.post(`${base}/${cancelled.id}/cancel`, {
    requestId: uuid(),
    expectedAttempt: 1,
  });
  expect(cancel.status).toBe(200);

  await fx.reportTrain(await verifyWith([last]), { kind: "verified" });
  const land = await fx.claimTrain();
  if (land?.kind !== "land") throw new Error("Expected land work");
  expect(land.members.map(({ status }) => status)).toEqual([
    "aborted",
    "needs_action",
    "included",
  ]);
  // Neither batch that left can be dispatched by this landing.
  expect(await fx.reportDispatch(land, cancelled.id)).toBe(409);
  expect(await fx.reportDispatch(land, ejected.id)).toBe(409);

  await fx.expireLease(land.id);
  const lost = await fx.claimTrain();
  expect(lost).toMatchObject({ kind: "reconcile", undispatched: [last.id] });
  if (!lost) throw new Error("Expected reconcile work");
  const settled = await fx.reportTrain(lost, {
    kind: "landed",
    reason: "Reconciled",
    memberResults: [{ batchId: last.id, status: "aborted", commits: [] }],
  });
  expect(settled.state).toBe("failed");
  expect(await fx.readBatch(last.id)).toMatchObject({ state: "queued" });
  expect(await fx.readBatch(cancelled.id)).toMatchObject({
    state: "cancelled",
  });
  expect(await fx.readBatch(ejected.id)).toMatchObject({
    state: "needs-action",
  });
});

test("a stored request ID reaches reconciliation, and a retry replaces it", async () => {
  await using fx = await setup({ trainFirst: true });
  const { first, second, land } = await startLanding(fx);
  const firstId = uuid();
  const retryId = uuid();
  for (const id of [null, firstId, null]) {
    expect(await fx.reportDispatch(land, first.id, id)).toBe(200);
  }
  await fx.expireLease(land.id);
  const uncertain = await fx.claimTrain();
  expect(uncertain?.members[0]?.githubRequestId).toBeNull();

  await using other = await setup({ trainFirst: true });
  const next = await startLanding(other);
  for (const id of [null, firstId, null, retryId]) {
    expect(await other.reportDispatch(next.land, next.first.id, id)).toBe(200);
  }
  await other.expireLease(next.land.id);
  const known = await other.claimTrain();
  expect(known).toMatchObject({
    members: [{ githubRequestId: retryId }, { githubRequestId: null }],
    undispatched: [second.id],
  });
  if (!known) throw new Error("Expected reconcile work");
  const settled = await other.reportTrain(known, {
    kind: "landed",
    reason: "Reconciled",
    memberResults: [
      {
        batchId: next.first.id,
        status: "needs_action",
        commits: [],
        reason: "Conflict",
      },
      { batchId: next.second.id, status: "aborted", commits: [] },
    ],
  });
  expect(settled.state).toBe("failed");
  expect(await other.readBatch(next.second.id)).toMatchObject({
    state: "queued",
  });
});

test("a worker or Hub without landing records gets no field it would reject, and no proof", async () => {
  await using fx = await setup({ trainFirst: true });
  const { first, land } = await startLanding(fx, "");
  expect(await fx.reportDispatch(land, first.id)).toBe(409);
  await fx.expireLease(land.id);
  const older = await fx.claimTrain("");
  expect(older).not.toHaveProperty("undispatched");
  await fx.expireLease(land.id);
  const newer = await fx.claimTrain();
  expect(newer?.kind).toBe("reconcile");
  expect(newer).not.toHaveProperty("undispatched");
});

test("a landing record from an earlier claim never vouches for a later one", async () => {
  await using fx = await setup({ trainFirst: true });
  const { land } = await startLanding(fx);
  await fx.reportTrain(land, { kind: "pending", reason: "Main is pending" });
  await fx.expireLease(land.id);
  const again = await fx.claimTrain("");
  expect(again?.kind).toBe("land");
  await fx.expireLease(land.id);
  const reconcile = await fx.claimTrain();
  expect(reconcile?.kind).toBe("reconcile");
  expect(reconcile).not.toHaveProperty("undispatched");
});

test("a train that lands nothing ends failed and leaves no batch reserved to it", async () => {
  await using fx = await setup({ trainFirst: true });
  const { first, second, land } = await startLanding(fx);
  const failed = await fx.reportTrain(land, {
    kind: "landed",
    reason: "No train batches could land on GitHub.",
    memberResults: [
      {
        batchId: first.id,
        status: "needs_action",
        commits: [],
        reason: "GitHub refused the merge",
      },
      { batchId: second.id, status: "aborted", commits: [] },
    ],
  });
  expect(failed).toMatchObject({ state: "failed", terminal: true });
  expect(failed.mainPipeline).toBeUndefined();
  expect(failed.landedAt).toBeUndefined();

  const rejected = await fx.readBatch(first.id);
  expect(rejected).toMatchObject({ state: "needs-action" });
  expect(rejected.trainId).toBeUndefined();
  const requeued = await fx.readBatch(second.id);
  expect(requeued).toMatchObject({ state: "queued" });
  expect(requeued.trainId).toBeUndefined();

  const cancel = await fx.post(`${base}/${first.id}/cancel`, {
    requestId: uuid(),
    expectedAttempt: rejected.attempt,
  });
  expect(cancel.status).toBe(200);
  await fx.expireLease(land.id);
  const next = await fx.claimTrain();
  expect(next).toMatchObject({ kind: "assemble" });
  expect(next?.members.map((member) => member.batchId)).toEqual([second.id]);
});
