import { Temporal } from "@js-temporal/polyfill";
import {
  MergePriorityReceiptSchema,
  type MergePriorityRequest,
  type MergeStatus,
} from "@shepherdjerred/ops-model/merge.ts";
import { trainBranchName } from "@shepherdjerred/ops-model/merge-train.ts";
import { expect, test } from "vitest";
import { MERGE_BASE_PATH } from "./merge-fixture.ts";
import {
  auth,
  baseSha,
  queueForTrain,
  setup,
  trainSha,
  tree1,
  uuid,
} from "./merge-train-fixture.ts";

type Fixture = Awaited<ReturnType<typeof setup>>;
const config = { trainFirst: true, maxBatchSize: 4, maxPrsPerTrain: 4 };
const route = (batch: MergeStatus) =>
  `${MERGE_BASE_PATH}/${batch.id}/prioritize`;

function request(batch: MergeStatus): MergePriorityRequest {
  return {
    requestId: uuid(),
    expectedAttempt: batch.attempt,
    members: batch.members,
    reason: "Reduce the time spent verifying unrelated changes",
  };
}

async function grant(fx: Fixture, batch: MergeStatus, input = request(batch)) {
  const response = await fx.post(route(batch), input);
  expect(response.status).toBe(200);
  return MergePriorityReceiptSchema.parse(await response.json());
}

async function prepare(fx: Fixture, batch: MergeStatus) {
  const work = await fx.claimBatch();
  if (work?.id !== batch.id)
    throw new Error("Expected preparation for " + batch.id);
  return fx.reportBatch(work, {
    kind: "needs-train",
    baseSha,
    reason: "Eligible",
  });
}

async function assemble(fx: Fixture) {
  const work = await fx.claimTrain();
  if (work?.kind !== "assemble") throw new Error("Expected an assembly claim");
  return work;
}

async function selectedPrs(fx: Fixture) {
  const claim = await assemble(fx);
  return claim.members.flatMap((batch) => batch.members.map(({ pr }) => pr));
}

test("only an operator can request priority and an exact replay cannot renew it", async () => {
  await using fx = await setup(config);
  const batch = await prepare(fx, await fx.submitPr(101));
  const input = request(batch);
  const post = (body: unknown) => fx.post(route(batch), body);
  expect(await fx.post(route(batch), input, auth)).toMatchObject({
    status: 403,
  });
  expect(await post({ ...input, reason: "   " })).toMatchObject({
    status: 400,
  });
  expect(
    await post({ ...input, expiresAt: "2099-01-01T00:00:00Z" }),
  ).toMatchObject({ status: 400 });
  const receipt = await grant(fx, batch, input);
  expect(receipt).toMatchObject({
    id: batch.id,
    attempt: batch.attempt,
    requestId: input.requestId,
  });
  expect(
    Temporal.Instant.from(receipt.requestedAt).add({ hours: 3 }).toString(),
  ).toBe(Temporal.Instant.from(receipt.expiresAt).toString());
  expect(await fx.readBatch(batch.id)).toEqual(batch);
  const [audit] = await fx.sql<unknown[]>`
    SELECT payload FROM merge_requests WHERE request_id = ${input.requestId}`;
  expect(audit).toMatchObject({ payload: { actor: "operator", input } });
  expect(await post({ ...input, reason: "Different request" })).toMatchObject({
    status: 409,
  });
  expect(await post(request(batch))).toMatchObject({ status: 409 });
  expect(await selectedPrs(fx)).toEqual([101]);
  expect(await grant(fx, batch, input)).toEqual(receipt);
});

test("unprepared, claimed and assigned batches cannot be promoted", async () => {
  await using fx = await setup(config);
  const batch = await fx.submitPr(102);
  const promote = () => fx.post(route(batch), request(batch));
  expect(await promote()).toMatchObject({ status: 409 });
  const work = await fx.claimBatch();
  if (work?.id !== batch.id) throw new Error("Expected a preparation claim");
  expect(await promote()).toMatchObject({ status: 409 });
  await fx.reportBatch(work, {
    kind: "ready",
    prepared: { baseSha, treeSha: tree1, stackNumber: null },
  });
  const later = await prepare(fx, await fx.submitPr(103));
  await grant(fx, batch);
  const assembly = await assemble(fx);
  expect(await fx.post(route(later), request(later))).toMatchObject({
    status: 409,
  });
  expect(await fx.readBatch(later.id)).toMatchObject({ trainId: assembly.id });
});

test("the complete ordered stack and attempt must match, and both PRs count toward the quota", async () => {
  await using fx = await setup(config);
  await queueForTrain(fx, [111, 112, 113]);
  const stack = await prepare(fx, await fx.submitStack([114, 115]));
  const later = await prepare(fx, await fx.submitPr(116));
  const input = request(stack);
  for (const invalid of [
    { expectedAttempt: stack.attempt + 1 },
    { members: stack.members.toReversed() },
    { members: stack.members.slice(1) },
    {
      members: stack.members.map((member) =>
        member.pr === 115 ? { ...member, headSha: trainSha } : member,
      ),
    },
  ]) {
    expect(await fx.post(route(stack), { ...input, ...invalid })).toMatchObject(
      { status: 409 },
    );
  }
  await grant(fx, stack, input);
  await grant(fx, later);
  expect(await selectedPrs(fx)).toEqual([114, 115, 111, 112]);
  const waiting = await fx.readBatch(later.id);
  expect(waiting.trainId).toBeUndefined();
});

test("a stack too large for priority still qualifies intact in its ordinary place", async () => {
  await using fx = await setup(config);
  const stack = await prepare(fx, await fx.submitStack([117, 118, 119]));
  expect(await fx.post(route(stack), request(stack))).toMatchObject({
    status: 409,
  });
  expect(await selectedPrs(fx)).toEqual([117, 118, 119]);
});

test("priority leaves room for the entire oldest stack even when it exceeds half the limit", async () => {
  await using fx = await setup(config);
  await prepare(fx, await fx.submitStack([117, 118, 119]));
  const requests = await queueForTrain(fx, [120, 121]);
  for (const batch of requests.toReversed()) await grant(fx, batch);
  expect(await selectedPrs(fx)).toEqual([121, 117, 118, 119]);
});

test("priority cannot divert a batch from single dispatch", async () => {
  await using fx = await setup({ ...config, trainFirst: false });
  const batch = await prepare(fx, await fx.submitPr(120));
  expect(await fx.post(route(batch), request(batch))).toMatchObject({
    status: 409,
  });
});

test.each([
  { maxBatchSize: 5, expected: [125, 124, 101, 102, 103] },
  {
    maxBatchSize: 10,
    expected: [125, 124, 123, 122, 101, 102, 103, 104, 105, 106],
  },
])(
  "oldest requests get at most half of $maxBatchSize slots and never more than four",
  async ({ maxBatchSize, expected }) => {
    await using fx = await setup({
      trainFirst: true,
      maxBatchSize,
      maxPrsPerTrain: 20,
    });
    await queueForTrain(fx, [101, 102, 103, 104, 105, 106, 107]);
    const tail = await queueForTrain(fx, [121, 122, 123, 124, 125]);
    for (const batch of tail.toReversed()) await grant(fx, batch);
    expect(await selectedPrs(fx)).toEqual(expected);
  },
);

test("replaying an expired one-hour receipt preserves its original deadline", async () => {
  await using fx = await setup(config);
  await queueForTrain(fx, [131, 132, 133, 134]);
  const last = await prepare(fx, await fx.submitPr(135));
  const input = request(last);
  const receipt = await grant(fx, last, input);
  // Simulate a receipt issued by the previous Hub one hour and a minute ago.
  const start = Temporal.Instant.from(receipt.requestedAt).subtract({
    minutes: 61,
  });
  const requestedAt = start.toString({ smallestUnit: "millisecond" });
  const expiresAt = start
    .add({ hours: 1 })
    .toString({ smallestUnit: "millisecond" });
  await fx.sql`UPDATE merge_admission_priority
    SET requested_at = ${requestedAt}, expires_at = ${expiresAt}
    WHERE request_id = ${input.requestId}`;
  expect(await grant(fx, last, input)).toEqual({
    ...receipt,
    requestedAt,
    expiresAt,
  });
  expect(await fx.post(route(last), request(last))).toMatchObject({
    status: 409,
  });
  expect(await selectedPrs(fx)).toEqual([131, 132, 133, 134]);
});

test.each([
  { hours: 2, expected: [135, 131, 132, 133] },
  { hours: 3, expected: [131, 132, 133, 134] },
])(
  "regular admission honors a new receipt's deadline after $hours hours",
  async ({ hours, expected }) => {
    await using fx = await setup(config);
    await queueForTrain(fx, [131, 132, 133, 134]);
    const last = await prepare(fx, await fx.submitPr(135));
    await grant(fx, last);
    // Move both timestamps together to preserve the lifetime assigned by Hub.
    await fx.sql`UPDATE merge_admission_priority
    SET requested_at = requested_at - make_interval(hours => ${hours}::int),
        expires_at = expires_at - make_interval(hours => ${hours}::int)
    WHERE batch_id = ${last.id}`;
    expect(await selectedPrs(fx)).toEqual(expected);
  },
);

test("a conflict deferred after assignment returns to FIFO even on an exact replay", async () => {
  await using fx = await setup(config);
  await queueForTrain(fx, [141, 142, 143, 144, 145, 146]);
  const lead = await prepare(fx, await fx.submitPr(147));
  const deferred = await prepare(fx, await fx.submitPr(148));
  await grant(fx, lead);
  const input = request(deferred);
  const receipt = await grant(fx, deferred, input);
  const first = await assemble(fx);
  expect(first.members.map((m) => m.batchId).slice(0, 2)).toEqual([
    lead.id,
    deferred.id,
  ]);
  await fx.reportTrain(first, {
    kind: "all-evicted",
    reason: "No surviving members",
    evicted: first.members.map(({ batchId }) => ({
      batchId,
      reason: "Conflicts during assembly",
      requeue: batchId === deferred.id,
    })),
  });
  expect(await grant(fx, deferred, input)).toEqual(receipt);
  expect(await fx.readBatch(deferred.id)).toMatchObject({
    attempt: deferred.attempt,
    state: "queued",
    trainEligibleBaseSha: baseSha,
  });
  expect(await selectedPrs(fx)).toEqual([143, 144, 145, 146]);
});

test("operator requests do not reorder the spare pair behind an active root", async () => {
  await using fx = await setup({ ...config, maxParallelTrains: 2 });
  await queueForTrain(fx, [151, 152, 153, 154]);
  const root = await assemble(fx);
  await queueForTrain(fx, [155, 156]);
  const last = await prepare(fx, await fx.submitPr(157));
  await grant(fx, last);
  await fx.reportTrain(root, {
    kind: "assembled",
    baseSha,
    branchName: trainBranchName(root.id, root.attempt),
    trainSha,
    included: root.members.map(({ batchId }) => ({
      batchId,
      expectedTreeSha: tree1,
    })),
    evicted: [],
  });
  expect(await selectedPrs(fx)).toEqual([155, 156]);
  const waiting = await fx.readBatch(last.id);
  expect(waiting.trainId).toBeUndefined();
});

test("an incident recovery retains its exclusive claim ahead of operator requests", async () => {
  await using fx = await setup(config, {
    activeIncident: (id, pr) => Promise.resolve(id === "INC-9" && pr === 162),
  });
  const routine = await prepare(fx, await fx.submitPr(161));
  await grant(fx, routine);
  const recovery = await prepare(fx, await fx.submitPr(162, "INC-9"));
  expect(await fx.post(route(recovery), request(recovery))).toMatchObject({
    status: 409,
  });
  expect(await selectedPrs(fx)).toEqual([162]);
  const waiting = await fx.readBatch(routine.id);
  expect(waiting.trainId).toBeUndefined();
});
