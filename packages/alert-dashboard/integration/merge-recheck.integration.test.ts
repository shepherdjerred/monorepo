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

async function queueCandidate(fx: Fixture, prs: readonly number[]) {
  if (prs.length === 1) {
    await queueForTrain(fx, prs);
    return;
  }
  const submitted = await fx.submitStack(prs);
  const stack = await fx.claimBatch();
  if (stack?.id !== submitted.id) throw new Error("Expected stack");
  await fx.reportBatch(stack, {
    kind: "needs-train",
    baseSha,
    reason: "Eligible",
  });
}

const candidates = [
  { mode: "single", prs: [13], affectedPr: 13 },
  { mode: "atomic", prs: [13, 14], affectedPr: 14 },
];

test.each(candidates)(
  "idle verification flags an obsolete $mode head without replacing it",
  async ({ mode, prs, affectedPr }) => {
    await using fx = await setup(config);
    await queueForTrain(fx, [11, 12]);
    await queueCandidate(fx, prs);
    await queueForTrain(fx, [15]);
    const before = await fx.readBatch("MB-3");
    expect(await fx.claimBatch()).toBeNull();
    await startVerification(fx);
    expect(await fx.claimBatch()).toBeNull();
    await idle(fx);
    const stale = await fx.claimBatch();
    if (!stale) throw new Error("Expected read-only recheck");
    expect(stale).toMatchObject({
      id: before.id,
      mode,
      kind: "prepare",
      trainFirst: true,
      members: before.members,
      attempt: 1,
    });
    expect(await fx.claimBatch()).toBeNull();
    const blocked = await fx.reportBatch(stale, {
      kind: "needs-action",
      affectedPr,
      reason: "Pull request head or diff parent changed",
    });
    expect(blocked).toMatchObject({
      state: "needs-action",
      affectedPr,
      mode,
      members: before.members,
      attempt: 1,
      needsAction: true,
    });
    expect(blocked.trainEligibleBaseSha).toBeUndefined();
    expect(await fx.claimBatch()).toBeNull();
    await idle(fx);
    expect(await fx.claimBatch()).toMatchObject({ id: "MB-4" });
  },
);

test.each(candidates)(
  "fresh $mode preflight keeps its position and runs once on the new base",
  async ({ mode, prs }) => {
    await using fx = await setup(config);
    await queueForTrain(fx, [21, 22]);
    await queueCandidate(fx, prs);
    await startVerification(fx);
    await idle(fx);
    const before = await fx.readBatch("MB-3");
    expect(before.members.map((member) => member.pr)).toEqual(prs);
    expect(before.queuePosition).not.toBeNull();
    const work = await fx.claimBatch();
    if (!work) throw new Error("Expected a recheck");
    expect(work.members).toEqual(before.members);
    const after = await fx.reportBatch(work, {
      kind: "needs-train",
      reason: "Eligible",
      baseSha: current,
    });
    expect(after).toMatchObject({
      id: before.id,
      state: "queued",
      mode,
      attempt: before.attempt,
      queuePosition: before.queuePosition,
      members: before.members,
      trainEligibleBaseSha: current,
    });
    await idle(fx);
    expect(await fx.claimBatch()).toBeNull();
  },
);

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

test("a larger stack and a producer keep their original admission", async () => {
  await using fx = await setup(config);
  await queueForTrain(fx, [51, 52]);
  await queueCandidate(fx, [53, 54, 55]);
  await queueForTrain(fx, [56, 57]);
  await fx.sql`UPDATE merge_batches SET snapshot = snapshot ||
    '{"producer":"ci-image-pin"}'::jsonb WHERE id = 'MB-4'`;
  await startVerification(fx);
  await idle(fx);
  expect(await fx.claimBatch()).toBeNull();
  const queued = await fx.readBatch("MB-3");
  expect(queued.members.map((member) => member.pr)).toEqual([53, 54, 55]);
});

test("an automatic pair is never rechecked as a submitted stack", async () => {
  await using fx = await setup(config);
  await queueForTrain(fx, [81, 82]);
  await queueCandidate(fx, [83, 84]);
  await fx.sql`UPDATE merge_batches SET snapshot = snapshot ||
    '{"mode":"automatic"}'::jsonb WHERE id = 'MB-3'`;
  await startVerification(fx);
  await idle(fx);
  expect(await fx.claimBatch()).toBeNull();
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
