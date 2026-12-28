import { expect, test } from "vitest";
import { MERGE_INTERNAL_PATH } from "./merge-fixture.ts";
import {
  auth,
  baseSha,
  queueForTrain,
  setup,
  trainSha,
  tree1,
  uuid,
} from "./merge-train-fixture.ts";

const config = { trainFirst: true, maxBatchSize: 3, maxPrsPerTrain: 3 };
const capable = "?refill=1";
const conflict = (batchId: string) => ({
  batchId,
  reason: "Conflicts on main",
});
type Fixture = Awaited<ReturnType<typeof setup>>;

async function initial(fx: Fixture, query = capable) {
  const claim = await fx.claimTrain(query);
  if (claim?.kind !== "assemble") throw new Error("Expected assembly");
  return claim;
}

async function prepareStack(fx: Fixture, prs: number[]) {
  const batch = await fx.submitStack(prs);
  const work = await fx.claimBatch();
  if (work?.id !== batch.id) throw new Error("Expected stack preparation");
  await fx.reportBatch(work, {
    kind: "needs-train",
    baseSha,
    reason: "Eligible",
  });
  return batch;
}

test("fills a conflict once with the next whole batch, then verifies the new group", async () => {
  await using fx = await setup(config);
  const batches = await queueForTrain(fx, [101, 102, 103, 104, 105]);
  const first = await initial(fx);
  expect(first.refillEnabled).toBe(true);
  const gap = batches[1];
  if (!gap) throw new Error("Missing batch");
  const status = await fx.reportTrain(first, {
    kind: "refill",
    baseSha,
    evicted: [conflict(gap.id)],
  });
  expect(status.state).toBe("assembling");
  expect(status.trainSha).toBeNull();
  const evicted = await fx.readBatch(gap.id);
  expect(evicted.state).toBe("needs-action");
  const again = await initial(fx);
  expect(again.id).toBe(first.id);
  expect(again.attempt).toBe(first.attempt);
  expect(again.refillEnabled).toBeUndefined();
  const live = again.members.filter((member) => member.status === "included");
  expect(live.flatMap((m) => m.members)).toEqual(
    batches
      .slice(0, 4)
      .filter((b) => b.id !== gap.id)
      .flatMap((b) => b.members),
  );
  const saved = await fx.reportTrain(again, {
    kind: "assembled",
    baseSha,
    branchName: "merge-train/" + again.id + "-a1",
    trainSha,
    included: live.map(({ batchId }) => ({ batchId, expectedTreeSha: tree1 })),
    evicted: [],
  });
  expect(saved.state).toBe("verifying");
  for (const entry of live) {
    const batch = await fx.readBatch(entry.batchId);
    expect(batch.trainId).toBe(first.id);
  }
  const released = await fx.readBatch(gap.id);
  expect(released.trainId).toBeUndefined();
});

test("a deferred batch cannot consume its own vacancy and a large stack stays intact", async () => {
  await using fx = await setup(config);
  const [first] = await queueForTrain(fx, [111, 112, 113]);
  if (!first) throw new Error("Missing first batch");
  const stack = await prepareStack(fx, [114, 115]);
  const [later] = await queueForTrain(fx, [116]);
  if (!later) throw new Error("Missing replacement");
  const claim = await initial(fx);
  await fx.reportTrain(claim, {
    kind: "refill",
    baseSha,
    evicted: [
      {
        ...conflict(first.id),
        requeue: true,
        reason: "Conflicts only with an earlier member",
      },
    ],
  });
  const again = await initial(fx);
  expect(
    again.members
      .filter((m) => m.status === "included")
      .flatMap((m) => m.members.map((p) => p.pr)),
  ).toEqual([112, 113, 116]);
  const replacement = await fx.readBatch(later.id);
  expect(replacement.trainId).toBe(claim.id);
  for (const batch of [stack, first]) {
    const left = await fx.readBatch(batch.id);
    expect(left.state).toBe("queued");
    expect(left.trainId).toBeUndefined();
    expect(left.members).toEqual(batch.members);
  }
});

test("an old worker, a repeated claim, and an empty backlog get no offer", async () => {
  await using fx = await setup(config);
  await queueForTrain(fx, [121, 122, 123, 124]);
  const old = await initial(fx, "?recordsLanding=1");
  expect(old.refillEnabled).toBeUndefined();
  await fx.expireLease(old.id);
  const retry = await initial(fx);
  expect(retry.id).toBe(old.id);
  expect(retry.refillEnabled).toBeUndefined();
  await using other = await setup(config);
  await queueForTrain(other, [131, 132, 133]);
  const last = await initial(other);
  expect(last.refillEnabled).toBeUndefined();
});

test("a rejected vacancy report cannot evict another train's work or empty this group", async () => {
  await using fx = await setup(config);
  const batches = await queueForTrain(fx, [141, 142, 143, 144]);
  const claim = await initial(fx);
  const [a, b, c, other] = batches.map((batch) => conflict(batch.id));
  if (!a || !b || !c || !other) throw new Error("Missing batch");
  for (const evicted of [[other], [a, a], [a, b, c]]) {
    const response = await fx.post(
      MERGE_INTERNAL_PATH + "/train/result",
      {
        requestId: uuid(),
        id: claim.id,
        attempt: claim.attempt,
        revision: claim.revision,
        outcome: { kind: "refill", baseSha, evicted },
      },
      auth,
    );
    expect(response.status).toBe(409);
  }
  const kept = await fx.readBatch(a.batchId);
  const waiting = await fx.readBatch(other.batchId);
  expect(kept.trainId).toBe(claim.id);
  expect(waiting.trainId).toBeUndefined();
});

test("a recovery request arriving during staging gets priority over replacements", async () => {
  await using fx = await setup(config, {
    activeIncident: (id, pr) => Promise.resolve(id === "INC-9" && pr === 200),
  });
  const [first] = await queueForTrain(fx, [151, 152, 153, 154]);
  if (!first) throw new Error("Missing batch");
  const claim = await initial(fx);
  expect(claim.refillEnabled).toBe(true);
  const emergency = await fx.submitPr(200, "INC-9");
  const prep = await fx.claimBatch();
  if (prep?.id !== emergency.id)
    throw new Error("Expected recovery preparation");
  await fx.reportBatch(prep, {
    kind: "needs-train",
    baseSha,
    reason: "Eligible",
  });
  const updated = await fx.reportTrain(claim, {
    kind: "refill",
    baseSha,
    evicted: [conflict(first.id)],
  });
  expect(updated.members.filter((m) => m.status === "included")).toHaveLength(
    2,
  );
  const recovery = await initial(fx);
  expect(recovery.incidentId).toBe("INC-9");
  expect(recovery.refillEnabled).toBeUndefined();
  expect(recovery.members.map((m) => m.batchId)).toEqual([emergency.id]);
});

test("a worker without a grant cannot request new members", async () => {
  await using fx = await setup(config);
  const [first] = await queueForTrain(fx, [151, 152, 153, 154]);
  if (!first) throw new Error("Missing batch");
  const claim = await initial(fx, "?recordsLanding=1");
  const response = await fx.post(
    MERGE_INTERNAL_PATH + "/train/result",
    {
      requestId: uuid(),
      id: claim.id,
      attempt: claim.attempt,
      revision: claim.revision,
      outcome: { kind: "refill", baseSha, evicted: [conflict(first.id)] },
    },
    auth,
  );
  expect(response.status).toBe(409);
  const batch = await fx.readBatch(first.id);
  expect(batch.trainId).toBe(claim.id);
});

test("considers at most four waiting batches and never splits a stack to force a fit", async () => {
  await using fx = await setup(config);
  const [first] = await queueForTrain(fx, [161, 162, 163]);
  if (!first) throw new Error("Missing batch");
  for (const pr of [164, 166, 168, 170]) await prepareStack(fx, [pr, pr + 1]);
  const [fifth] = await queueForTrain(fx, [172]);
  if (!fifth) throw new Error("Missing fifth candidate");
  const claim = await initial(fx);
  const result = await fx.reportTrain(claim, {
    kind: "refill",
    baseSha,
    evicted: [conflict(first.id)],
  });
  expect(result.members.filter((m) => m.status === "included")).toHaveLength(2);
  const pending = await fx.readBatch(fifth.id);
  expect(pending.trainId).toBeUndefined();
  const retry = await initial(fx);
  expect(retry.refillEnabled).toBeUndefined();
});

test("replaying a result cannot refill twice or reuse a claimed revision", async () => {
  await using fx = await setup(config);
  const [a, b] = await queueForTrain(fx, [181, 182, 183]);
  if (!a || !b) throw new Error("Missing batches");
  const stack = await prepareStack(fx, [184, 185]);
  const [last] = await queueForTrain(fx, [186]);
  if (!last) throw new Error("Missing last batch");
  const claim = await initial(fx);
  const result = {
    requestId: uuid(),
    id: claim.id,
    attempt: claim.attempt,
    revision: claim.revision,
    outcome: {
      kind: "refill",
      baseSha,
      evicted: [conflict(a.id), conflict(b.id)],
    },
  };
  const path = MERGE_INTERNAL_PATH + "/train/result";
  const initialResponse = await fx.post(path, result, auth);
  const replay = await fx.post(path, result, auth);
  expect(initialResponse.status).toBe(200);
  expect(replay.status).toBe(200);
  expect(await replay.json()).toEqual(await initialResponse.json());
  const stale = await fx.post(path, { ...result, requestId: uuid() }, auth);
  expect(stale.status).toBe(409);
  const included = await fx.readBatch(stack.id);
  const waiting = await fx.readBatch(last.id);
  expect(included.trainId).toBe(claim.id);
  expect(waiting.trainId).toBeUndefined();
  const again = await initial(fx);
  expect(
    again.members
      .filter((m) => m.status === "included")
      .flatMap((m) => m.members.map((p) => p.pr)),
  ).toEqual([183, 184, 185]);
});

test("a split child cannot refill with unrelated work", async () => {
  await using fx = await setup(config);
  await queueForTrain(fx, [191, 192, 193, 194, 195]);
  const root = await initial(fx);
  await fx.reportTrain(root, {
    kind: "assembled",
    baseSha,
    branchName: "merge-train/" + root.id + "-a1",
    trainSha,
    included: root.members.map(({ batchId }) => ({
      batchId,
      expectedTreeSha: tree1,
    })),
    evicted: [],
  });
  await fx.expireLease(root.id);
  const verify = await fx.claimTrain(capable);
  if (verify?.kind !== "verify") throw new Error("Expected verification");
  expect(verify.refillEnabled).toBeUndefined();
  await fx.reportTrain(verify, { kind: "ci-failed", reason: "A check failed" });
  const child = await initial(fx);
  expect(child.id).not.toBe(root.id);
  expect(child.refillEnabled).toBeUndefined();
});
