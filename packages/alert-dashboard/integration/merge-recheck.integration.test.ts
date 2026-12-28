import { expect, test } from "vitest";
import {
  baseSha,
  queueForTrain,
  setup,
  trainSha,
  tree1,
} from "./merge-train-fixture.ts";

type Fixture = Awaited<ReturnType<typeof setup>>;
const current = "e".repeat(40);

async function idle(fx: Fixture) {
  await fx.sql`UPDATE merge_batches SET available_at = now() - interval '2 minutes'
    WHERE snapshot->>'trainId' IS NULL`;
}

async function startVerification(fx: Fixture, base = current) {
  const work = await fx.claimTrain();
  if (work?.kind !== "assemble") throw new Error("Expected assembly");
  await fx.reportTrain(work, {
    kind: "assembled",
    baseSha: base,
    branchName: `merge-train/${work.id}-a1`,
    trainSha,
    included: work.members.map(({ batchId }) => ({
      batchId,
      expectedTreeSha: tree1,
    })),
    evicted: [],
  });
}

const config = { trainFirst: true, maxBatchSize: 2 };

test("idle verification finds an obsolete head before assembly without replacing it", async () => {
  await using fx = await setup(config);
  const batches = await queueForTrain(fx, [11, 12, 13, 14]);
  expect(await fx.claimBatch()).toBeNull();
  await startVerification(fx);
  expect(await fx.claimBatch()).toBeNull();
  await idle(fx);
  const stale = await fx.claimBatch();
  if (!stale) throw new Error("Expected read-only recheck");
  expect(stale).toMatchObject({
    id: "MB-3",
    kind: "prepare",
    trainFirst: true,
    members: batches[2]?.members,
    attempt: 1,
  });
  expect(await fx.claimBatch()).toBeNull();
  const blocked = await fx.reportBatch(stale, {
    kind: "needs-action",
    affectedPr: 13,
    reason: "Pull request head or diff parent changed",
  });
  expect(blocked).toMatchObject({
    state: "needs-action",
    members: batches[2]?.members,
    attempt: 1,
    needsAction: true,
  });
  expect(blocked.trainEligibleBaseSha).toBeUndefined();
  expect(await fx.claimBatch()).toBeNull();
  await idle(fx);
  expect(await fx.claimBatch()).toMatchObject({ id: "MB-4" });
});

test("fresh preflight keeps the queue position and is not scheduled again on that base", async () => {
  await using fx = await setup(config);
  await queueForTrain(fx, [21, 22, 23]);
  await startVerification(fx);
  await idle(fx);
  const before = await fx.readBatch("MB-3");
  const work = await fx.claimBatch();
  if (!work) throw new Error("Expected a recheck");
  const after = await fx.reportBatch(work, {
    kind: "needs-train",
    reason: "Eligible",
    baseSha: current,
  });
  expect(after).toMatchObject({
    attempt: before.attempt,
    queuePosition: before.queuePosition,
    members: before.members,
    trainEligibleBaseSha: current,
  });
  await idle(fx);
  expect(await fx.claimBatch()).toBeNull();
});

test("new work wins and a lost recheck is reclaimed as ordinary preparation", async () => {
  await using fx = await setup(config);
  await queueForTrain(fx, [31, 32, 33]);
  await startVerification(fx);
  await fx.submitPr(34);
  await idle(fx);
  expect(await fx.claimBatch()).toMatchObject({ id: "MB-4" });
  expect(await fx.claimBatch()).toBeNull();
  await fx.sql`UPDATE merge_batches SET available_at = now() WHERE id = 'MB-4'`;
  const newWork = await fx.claimBatch();
  if (!newWork) throw new Error("Expected reclaimed preparation");
  await fx.reportBatch(newWork, {
    kind: "needs-train",
    baseSha: current,
    reason: "Eligible",
  });
  await idle(fx);
  const stale = await fx.claimBatch();
  expect(stale).toMatchObject({ id: "MB-3" });
  await fx.sql`UPDATE merge_batches SET available_at = now() WHERE id = 'MB-3'`;
  const retry = await fx.claimBatch();
  expect(retry).toMatchObject({ id: "MB-3", kind: "prepare" });
  expect(retry?.revision).not.toEqual(stale?.revision);
});

test("a stack and a producer keep their original admission", async () => {
  await using fx = await setup(config);
  await queueForTrain(fx, [51, 52]);
  await fx.submitStack([53, 54]);
  const stack = await fx.claimBatch();
  if (!stack) throw new Error("Expected stack");
  await fx.reportBatch(stack, {
    kind: "needs-train",
    baseSha,
    reason: "Eligible",
  });
  await queueForTrain(fx, [55, 56]);
  await fx.sql`UPDATE merge_batches SET snapshot = snapshot ||
    '{"producer":"ci-image-pin"}'::jsonb WHERE id = 'MB-4'`;
  await startVerification(fx);
  await idle(fx);
  expect(await fx.claimBatch()).toBeNull();
  const queued = await fx.readBatch("MB-3");
  expect(queued.members.map((member) => member.pr)).toEqual([53, 54]);
});

test("an active incident supersedes background preparation", async () => {
  await using fx = await setup(config, {
    activeIncident: () => Promise.resolve(true),
  });
  await queueForTrain(fx, [61, 62, 63]);
  await fx.submitPr(64, "INC-10");
  const repair = await fx.claimBatch();
  if (!repair) throw new Error("Expected incident preparation");
  await fx.reportBatch(repair, {
    kind: "needs-train",
    baseSha,
    reason: "Recovery",
  });
  await startVerification(fx);
  await idle(fx);
  const recovery = await fx.readBatch("MB-4");
  expect(recovery.trainId).toBe("MT-1");
  expect(await fx.claimBatch()).toBeNull();
});

test("turning off train-first mode keeps the original batch worker", async () => {
  await using fx = await setup({ ...config, trainFirst: false });
  await queueForTrain(fx, [71, 72, 73]);
  await startVerification(fx);
  await idle(fx);
  expect(await fx.claimBatch()).toBeNull();
});

test("an already current front does not expand the lookahead into later batches", async () => {
  await using fx = await setup(config);
  await queueForTrain(fx, [41, 42, 43, 44, 45]);
  await startVerification(fx, baseSha);
  await idle(fx);
  await fx.sql`UPDATE merge_batches SET snapshot = jsonb_set(snapshot,
    '{trainEligibleBaseSha}', to_jsonb(${current}::text)) WHERE id = 'MB-5'`;
  expect(await fx.claimBatch()).toBeNull();
});
