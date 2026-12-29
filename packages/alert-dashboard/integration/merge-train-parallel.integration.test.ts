import { MergeActivitySchema } from "@shepherdjerred/ops-model/merge-activity.ts";
import {
  type MergeTrainWork,
  trainBranchName,
} from "@shepherdjerred/ops-model/merge-train.ts";
import { woodpeckerPipelineLink } from "@shepherdjerred/ops-model/tool-links.ts";
import { expect, test } from "vitest";
import {
  MERGE_BASE_PATH,
  MERGE_OPERATOR_HEADERS as operator,
} from "./merge-fixture.ts";
import {
  baseSha,
  commit1,
  mainPipeline,
  queueForTrain,
  setup,
  trainSha,
  tree1,
} from "./merge-train-fixture.ts";

type Fixture = Awaited<ReturnType<typeof setup>>;

async function activity(fx: Fixture, batchId: string) {
  const response = await fx.app.request(
    `${MERGE_BASE_PATH}/activity?batch=${batchId}`,
    {
      headers: operator,
    },
  );
  expect(response.status).toBe(200);
  return MergeActivitySchema.parse(await response.json());
}

async function claim(fx: Fixture, id: string, kind: MergeTrainWork["kind"]) {
  const work = await fx.claimTrain();
  expect(work).toMatchObject({ id, kind });
  if (work === null) throw new Error(`Expected ${kind} for ${id}`);
  return work;
}

async function assembled(fx: Fixture, work: MergeTrainWork, evicted?: string) {
  await fx.reportTrain(work, {
    kind: "assembled",
    baseSha: work.baseSha,
    branchName: trainBranchName(work.id, work.attempt),
    trainSha,
    included: work.members
      .filter(({ batchId }) => batchId !== evicted)
      .map(({ batchId }) => ({
        batchId,
        expectedTreeSha: tree1,
      })),
    evicted:
      evicted === undefined
        ? []
        : [{ batchId: evicted, reason: "Conflict against main" }],
  });
}

async function evictAll(fx: Fixture, work: MergeTrainWork) {
  const reason = "Conflict against main";
  await fx.reportTrain(work, {
    kind: "all-evicted",
    evicted: work.members.map(({ batchId }) => ({ batchId, reason })),
    reason,
  });
}

const verified = {
  kind: "verified" as const,
  pipelineUrl: woodpeckerPipelineLink(91).url,
};

/** MT-1 failed and split into MT-2 and MT-3. */
async function split(fx: Fixture) {
  await queueForTrain(fx, [311, 312]);
  await assembled(fx, await claim(fx, "MT-1", "assemble"));
  await fx.expireLease("MT-1");
  await fx.reportTrain(await claim(fx, "MT-1", "verify"), {
    kind: "ci-failed",
    reason: "verify failed on combined train",
    pipelineUrl: woodpeckerPipelineLink(90).url,
  });
  await fx.sql`UPDATE merge_trains SET branch_cleaned = true WHERE id = 'MT-1'`;
}

async function queueWaitingBatch(fx: Fixture, pr: number) {
  const [batch] = await queueForTrain(fx, [pr]);
  if (!batch) throw new Error("Expected a waiting batch");
  return batch.id;
}

async function queueStack(fx: Fixture, prs: readonly number[]) {
  const stack = await fx.submitStack(prs);
  const prep = await fx.claimBatch();
  if (!prep) throw new Error("Expected stack preparation");
  expect(prep.id).toBe(stack.id);
  await fx.reportBatch(prep, {
    kind: "needs-train",
    baseSha,
    reason: "Eligible",
  });
  return stack;
}

async function expectUnassigned(fx: Fixture, id: string) {
  const batch = await fx.readBatch(id);
  expect(batch.trainId).toBeUndefined();
}

test("both halves of a split verify at once when two trains are allowed, and one lands at a time", async () => {
  await using fx = await setup({ maxParallelTrains: 2 });
  await split(fx);
  await assembled(fx, await claim(fx, "MT-2", "assemble"));
  await assembled(fx, await claim(fx, "MT-3", "assemble"));

  await fx.expireLease("MT-2");
  await fx.reportTrain(await claim(fx, "MT-2", "verify"), verified);
  const land = await claim(fx, "MT-2", "land");
  // Main is moving, so the other train must not judge its base yet.
  await fx.expireLease("MT-3");
  expect(await fx.claimTrain()).toBeNull();
  await fx.reportTrain(land, {
    kind: "landed",
    reason: "Landed the left half",
    memberResults: land.members.map(({ batchId }) => ({
      batchId,
      status: "landed",
      commits: [commit1],
    })),
  });

  const other = await claim(fx, "MT-3", "verify");
  expect(other.siblingLandedTip).toBe(commit1);
  expect(other).not.toHaveProperty("evidenceEnabled");
});

test("activity keeps a stale pass with its original attempt and records a landing hold and main proof separately", async () => {
  await using fx = await setup({ maxParallelTrains: 2 });
  await queueForTrain(fx, [311, 312]);
  const path = MERGE_BASE_PATH + "/activity?batch=MB-1";
  const denied = await fx.app.request(path);
  expect(denied.status).toBe(403);
  const invalid = await fx.app.request(
    MERGE_BASE_PATH + "/activity?batch=bad",
    {
      headers: operator,
    },
  );
  expect(invalid.status).toBe(400);
  await assembled(fx, await claim(fx, "MT-1", "assemble"));
  const capable = async (kind: MergeTrainWork["kind"]) => {
    await fx.expireLease("MT-1");
    const work = await fx.claimTrain("?recordsLanding=1&evidence=1");
    if (!work) throw new Error("Missing train work");
    expect(work).toMatchObject({ kind, evidenceEnabled: true });
    return work;
  };
  const ci = {
    startedAt: "2026-12-18T01:12:00Z",
    finishedAt: "2026-12-18T01:18:00Z",
  };
  const stalePass = { pipelineUrl: woodpeckerPipelineLink(89).url, ci };
  const reset = await fx.reportTrain(await capable("verify"), {
    kind: "stale-base",
    newBaseSha: commit1,
    reason: "Another train landed first",
    stalePass,
  });
  expect(reset).not.toHaveProperty("stalePass");
  expect(reset).not.toHaveProperty("ci");
  await assembled(fx, await claim(fx, "MT-1", "assemble"));
  await fx.reportTrain(await capable("verify"), verified);
  const landingGate = {
    blocker: "verification" as const,
    headSha: commit1,
    pipelineUrl: woodpeckerPipelineLink(90).url,
    workflows: [{ name: "playwright-e2e", state: "running" }],
  };
  await fx.reportTrain(await capable("land"), {
    kind: "pending",
    reason: "Waiting for main",
    landingGate,
  });
  const waiting = await activity(fx, "MB-1");
  expect(waiting.maxParallelTrains).toBe(2);
  expect(waiting.runs).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: "checks",
        attempt: 1,
        state: "passed",
        previousBase: true,
        observed: false,
        startedAt: ci.startedAt,
        endedAt: ci.finishedAt,
        url: stalePass.pipelineUrl,
      }),
      expect.objectContaining({
        kind: "merge",
        attempt: 2,
        state: "waiting",
        blocker: "verification",
        workflows: ["playwright-e2e"],
        url: landingGate.pipelineUrl,
      }),
    ]),
  );
  const land = await capable("land");
  const memberResults = land.members.map(({ batchId }) => ({
    batchId,
    status: "landed" as const,
    commits: [commit1],
  }));
  await fx.reportTrain(land, {
    kind: "landed",
    reason: "Landed",
    memberResults,
  });
  const firstReceipt = await activity(fx, "MB-1");
  await fx.reportTrain(await capable("reconcile"), {
    kind: "landed",
    reason: "Waiting for main checks",
    memberResults,
    mainPipeline: { ...mainPipeline, status: "pending" },
  });
  const checking = await activity(fx, "MB-1");
  expect(checking.runs.find((run) => run.kind === "main")).toMatchObject({
    state: "running",
    url: mainPipeline.url,
    startedAt: firstReceipt.runs.find((run) => run.kind === "merge")?.endedAt,
  });
  const verify = {
    name: "verify",
    state: "success",
    startedAt: "2026-12-18T02:02:00Z",
    finishedAt: "2026-12-18T02:03:00Z",
  };
  const publish = {
    name: "delivery-publish",
    state: "success",
    startedAt: "2026-12-18T02:04:00Z",
    finishedAt: "2026-12-18T02:05:00Z",
  };
  const mainWorkflows = [verify, publish];
  await fx.reportTrain(await capable("reconcile"), {
    kind: "merged",
    memberResults,
    mainPipeline,
    mainWorkflows,
  });
  const rows =
    await fx.sql`SELECT evidence FROM merge_train_events WHERE evidence IS NOT NULL ORDER BY revision`;
  expect([...rows]).toEqual([
    { evidence: { stalePass } },
    { evidence: { landingGate } },
    { evidence: { mainWorkflows } },
  ]);
  const done = await activity(fx, "MB-1");
  const wait = done.runs.find((run) => run.kind === "wait");
  expect(wait).toMatchObject({
    state: "passed",
    observed: true,
    blocker: "verification",
    workflows: ["playwright-e2e"],
    url: landingGate.pipelineUrl,
  });
  expect(wait?.endedAt).toBe(
    done.runs.find((run) => run.kind === "merge")?.startedAt,
  );
  for (const [kind, workflow] of [
    ["main", verify],
    ["publish", publish],
  ] as const) {
    expect(done.runs.find((run) => run.kind === kind)).toMatchObject({
      state: "passed",
      observed: false,
      startedAt: workflow.startedAt,
      endedAt: workflow.finishedAt,
    });
  }
});

test.each([3, 4])("a hint halves %i child batches", async (count) => {
  await using fx = await setup({ maxParallelTrains: 2 });
  const batches = await queueForTrain(
    fx,
    [311, 312, 313, 314, 315].slice(0, count + 1),
  );
  await assembled(fx, await claim(fx, "MT-1", "assemble"));
  await fx.expireLease("MT-1");
  const work = await fx.claimTrain("?recordsLanding=1&splitHints=1&evidence=1");
  if (!work) throw new Error("Expected root verification");
  expect(work).toMatchObject({
    id: "MT-1",
    kind: "verify",
    splitHintsEnabled: true,
    evidenceEnabled: true,
  });
  const failed = await fx.reportTrain(work, {
    kind: "ci-failed",
    reason: "Combined verification failed",
    isolateBatchId: "MB-2",
  });
  expect(failed.state).toBe("bisected");
  const history = await activity(fx, "MB-2");
  expect(history.runs.find((run) => run.trainId === "MT-1")).toMatchObject({
    state: "failed",
    isolated: "MB-2",
  });
  for (const batch of batches) {
    expect(await fx.readBatch(batch.id)).toMatchObject({
      state: "queued",
      trainId: batch.id === "MB-2" ? "MT-3" : "MT-2",
    });
  }
  for (const id of ["MT-2", "MT-3"]) {
    await assembled(fx, await claim(fx, id, "assemble"));
  }
  await fx.expireLease("MT-2");
  const rest = await fx.claimTrain("?recordsLanding=1&splitHints=1&evidence=1");
  if (!rest) throw new Error("Expected child verification");
  expect(rest).toMatchObject({
    id: "MT-2",
    kind: "verify",
    splitHintsEnabled: true,
  });
  expect(rest.members.map((m) => m.batchId)).toEqual(
    ["MB-1", "MB-3", "MB-4", "MB-5"].slice(0, count),
  );
  await fx.expireLease("MT-3");
  const alone = await claim(fx, "MT-3", "verify");
  expect(alone).not.toHaveProperty("splitHintsEnabled");
  expect(alone.members.map((m) => m.batchId)).toEqual(["MB-2"]);

  // Three allows a pair and a single. Four always splits two by two.
  await fx.reportTrain(rest, {
    kind: "ci-failed",
    reason: "Failed again",
    isolateBatchId: "MB-3",
  });
  const left = await claim(fx, "MT-4", "assemble");
  expect(left.members.map((m) => m.batchId)).toEqual(
    count === 3 ? ["MB-1", "MB-4"] : ["MB-1", "MB-3"],
  );
  for (const id of count === 3 ? ["MB-3"] : ["MB-4", "MB-5"]) {
    expect(await fx.readBatch(id)).toMatchObject({
      state: "queued",
      trainId: "MT-5",
    });
  }
  const child = await activity(fx, "MB-1");
  const run = child.runs.find((entry) => entry.trainId === "MT-2");
  if (count === 3) expect(run).toMatchObject({ isolated: "MB-3" });
  else expect(run).not.toHaveProperty("isolated");
});

test.each(["assembling", "verifying"])(
  "the split takes the first slot and one fresh FIFO stack takes the second while the split is %s",
  async (phase) => {
    await using fx = await setup({
      trainFirst: true,
      maxParallelTrains: 2,
      maxBatchSize: 2,
      maxPrsPerTrain: 2, // The first two-PR stack exceeds the spare PR limit.
      coalesceWindowSeconds: 30,
    });
    await split(fx);
    const stack = await queueStack(fx, [313, 314]);
    const next = await queueWaitingBatch(fx, 315);

    const first = await claim(fx, "MT-2", "assemble");
    await expectUnassigned(fx, stack.id);
    if (phase === "verifying") await assembled(fx, first);

    const fresh = await claim(fx, "MT-4", "assemble");
    expect(fresh.members).toMatchObject([
      { batchId: stack.id, members: stack.members },
    ]);
    expect(await fx.claimTrain()).toBeNull();
    await expectUnassigned(fx, next);
  },
);

test("the spare slot skips returning batches and regular groups still take them", async () => {
  await using fx = await setup({ maxParallelTrains: 2, trainFirst: true });
  await split(fx);
  const returning = await queueWaitingBatch(fx, 313);
  // A batch that left a previous train keeps its membership record.
  await fx.sql`INSERT INTO merge_train_members(train_id, batch_id, position, status)
    VALUES ('MT-1', ${returning}, 3, 'evicted_conflict')`;
  const firstTime = await queueWaitingBatch(fx, 314);
  await claim(fx, "MT-2", "assemble");
  const admitted = await claim(fx, "MT-4", "assemble");
  expect(admitted.members.map((m) => m.batchId)).toEqual([firstTime]);
  await expectUnassigned(fx, returning);
  await fx.sql`UPDATE merge_trains SET snapshot = snapshot || '{"state":"cancelled"}'::jsonb
    WHERE state = 'assembling'`;
  const regular = await claim(fx, "MT-5", "assemble");
  expect(regular.members.map((m) => m.batchId)).toEqual([returning]);
});

test.each([
  { maxBatchSize: 8, maxPrsPerTrain: 8, expected: 4 },
  { maxBatchSize: 7, maxPrsPerTrain: 15, expected: 3 },
  { maxBatchSize: 15, maxPrsPerTrain: 5, expected: 2 },
  { maxBatchSize: 30, maxPrsPerTrain: 30, expected: 4 },
])(
  "the spare slot takes $expected FIFO batches at limits $maxBatchSize/$maxPrsPerTrain, then yields to the waiting half",
  async ({ maxBatchSize, maxPrsPerTrain, expected }) => {
    await using fx = await setup({
      maxParallelTrains: 2,
      maxBatchSize,
      maxPrsPerTrain,
    });
    await split(fx);
    const waiting = await queueForTrain(fx, [313, 314, 315, 316, 317, 318]);
    const first = await claim(fx, "MT-2", "assemble");
    const waitingSlot = () => fx.sql`
      SELECT available_at::text, claimed FROM merge_trains WHERE id = 'MT-3'`;
    const before = await waitingSlot();
    const fresh = await claim(fx, "MT-4", "assemble");
    expect(await waitingSlot()).toEqual(before);
    expect(fresh.members.map((m) => m.batchId)).toEqual(
      waiting.slice(0, expected).map((batch) => batch.id),
    );
    expect(await fx.claimTrain()).toBeNull();
    await evictAll(fx, fresh);
    // Even if the admitted group disappears immediately, MT-3 goes next.
    await claim(fx, "MT-3", "assemble");
    await assembled(fx, first);
    for (const batch of waiting.slice(expected)) {
      await expectUnassigned(fx, batch.id);
    }
  },
);

test("a fresh group's own split cannot recursively admit another group", async () => {
  await using fx = await setup({ maxParallelTrains: 2 });
  await split(fx);
  const first = await claim(fx, "MT-2", "assemble");
  await queueForTrain(fx, [313, 314, 315]);
  const fresh = await claim(fx, "MT-4", "assemble");
  expect(fresh.members).toHaveLength(3);
  await assembled(fx, fresh);
  await evictAll(fx, first);
  await evictAll(fx, await claim(fx, "MT-3", "assemble"));
  await fx.expireLease("MT-4");
  await fx.reportTrain(await claim(fx, "MT-4", "verify"), {
    kind: "ci-failed",
    reason: "Failed combined verification",
  });

  const waiting = await queueForTrain(fx, [316, 317]);
  await claim(fx, "MT-5", "assemble");
  await claim(fx, "MT-6", "assemble");
  for (const batch of waiting) await expectUnassigned(fx, batch.id);
});

test("a lone split can still share its idle slot with one first-time batch", async () => {
  await using fx = await setup({ maxParallelTrains: 2 });
  await split(fx);
  await evictAll(fx, await claim(fx, "MT-2", "assemble"));
  await claim(fx, "MT-3", "assemble");
  const waiting = await queueForTrain(fx, [313, 314]);
  const fresh = await claim(fx, "MT-4", "assemble");
  expect(fresh.members.map((m) => m.batchId)).toEqual([waiting[0]?.id]);
});

function setupFourBatchQueue() {
  return setup({
    maxParallelTrains: 2,
    trainFirst: true,
    maxBatchSize: 4,
    maxPrsPerTrain: 8,
  });
}

async function assembleLargeRoot(fx: Fixture) {
  await queueForTrain(fx, [311, 312, 313, 314]);
  await assembled(fx, await claim(fx, "MT-1", "assemble"));
}

test.each([
  { stack: 3, singles: 1, evict: undefined, share: true },
  { stack: 2, singles: 2, evict: undefined, share: true },
  { stack: 4, singles: 0, evict: undefined, share: false },
  { stack: 2, singles: 1, evict: undefined, share: false },
  { stack: 4, singles: 1, evict: "MB-2", share: false },
  { stack: 3, singles: 2, evict: "MB-1", share: false },
  { stack: 3, singles: 2, evict: "MB-2", share: true },
])(
  "initial sharing counts included batches and PRs ($stack stacked, $singles singles, evict $evict)",
  async ({ stack, singles, evict, share }) => {
    await using fx = await setupFourBatchQueue();
    await queueStack(fx, [311, 312, 313, 314].slice(0, stack));
    await queueForTrain(fx, [315, 316].slice(0, singles));
    const root = await claim(fx, "MT-1", "assemble");
    expect(root.members).toHaveLength(1 + singles);
    await assembled(fx, root, evict);
    const pair = await queueForTrain(fx, [317, 318]);
    const spare = await fx.claimTrain();
    const ids = share ? pair.map((b) => b.id) : undefined;
    expect(spare?.members.map((m) => m.batchId)).toEqual(ids);
  },
);

test("a newly assembled root shares once with at most three fresh PRs and keeps its verify slot", async () => {
  await using fx = await setup({
    maxParallelTrains: 2,
    trainFirst: true,
    maxBatchSize: 8,
  });
  await assembleLargeRoot(fx);
  const returning = await queueWaitingBatch(fx, 315);
  await fx.sql`INSERT INTO merge_train_members(train_id, batch_id, position, status)
    VALUES ('MT-1', ${returning}, 5, 'evicted_conflict')`;
  const fresh = await queueForTrain(fx, [316, 317, 318, 319, 320]);
  const slot = () => fx.sql`
    SELECT available_at::text, claimed FROM merge_trains WHERE id = 'MT-1'`;
  const before = await slot();
  const spare = await claim(fx, "MT-2", "assemble");
  expect(spare.members.map((m) => m.batchId)).toEqual(
    fresh.slice(0, 3).map((b) => b.id),
  );
  expect(await slot()).toEqual(before);
  await evictAll(fx, spare);
  expect(await fx.claimTrain()).toBeNull();
  await fx.expireLease("MT-1");
  await fx.reportTrain(await claim(fx, "MT-1", "verify"), {
    kind: "ci-failed",
    reason: "Failed combined verification",
  });
  // Even after an immediate eviction, both halves get their slots before
  // another fresh pair can run.
  await claim(fx, "MT-3", "assemble");
  await claim(fx, "MT-4", "assemble");
  await expectUnassigned(fx, returning);
  for (const batch of fresh.slice(3)) await expectUnassigned(fx, batch.id);
});

test("a spare preserves FIFO when adjacent creation instants have different precision", async () => {
  await using fx = await setup({
    maxParallelTrains: 2,
    trainFirst: true,
    maxBatchSize: 8,
    maxPrsPerTrain: 8,
  });
  await assembleLargeRoot(fx);
  const first = await queueWaitingBatch(fx, 315);
  const second = await queueWaitingBatch(fx, 316);
  const third = await queueWaitingBatch(fx, 317);
  const fourth = await queueWaitingBatch(fx, 318);
  // Instant.toString() trims trailing zeros. The third timestamp sorts
  // after the fourth as text, despite being 900 microseconds earlier.
  await fx.sql`UPDATE merge_batches SET snapshot = jsonb_set(
    snapshot, '{createdAt}', to_jsonb(CASE id
      WHEN ${first} THEN '2026-01-01T00:00:00.097Z'
      WHEN ${second} THEN '2026-01-01T00:00:00.099Z'
      WHEN ${third} THEN '2026-01-01T00:00:00.1Z'
      WHEN ${fourth} THEN '2026-01-01T00:00:00.1009Z'
    END)) WHERE id IN (${first}, ${second}, ${third}, ${fourth})`;
  const spare = await claim(fx, "MT-2", "assemble");
  expect(spare.members.map((m) => m.batchId)).toEqual([first, second, third]);
  await expectUnassigned(fx, fourth);
});

test("a five-PR limit keeps the initial spare at one atomic pair", async () => {
  await using fx = await setup({
    maxParallelTrains: 2,
    trainFirst: true,
    maxPrsPerTrain: 5,
  });
  await assembleLargeRoot(fx);
  const stack = await queueStack(fx, [315, 316]);
  const next = await queueWaitingBatch(fx, 317);
  const pair = await claim(fx, "MT-2", "assemble");
  expect(pair.members).toMatchObject([
    { batchId: stack.id, members: stack.members },
  ]);
  await expectUnassigned(fx, next);
});

test.each([
  { maxPrsPerTrain: 5, order: [[315, 316, 317], [318], [319]], take: 0 },
  { maxPrsPerTrain: 5, order: [[315], [316, 317], [318]], take: 0 },
  { maxPrsPerTrain: 6, order: [[315], [316], [317]], take: 2 },
  { maxPrsPerTrain: 6, order: [[315], [316, 317]], take: 2 },
  { maxPrsPerTrain: 6, order: [[315, 316], [317]], take: 2 },
  { maxPrsPerTrain: 6, order: [[315, 316, 317]], take: 1 },
  { maxPrsPerTrain: 6, order: [[315, 316], [317, 318], [319]], take: 1 },
  { maxPrsPerTrain: 6, order: [[315, 316, 317, 318], [319], [320]], take: 0 },
  { maxPrsPerTrain: 6, order: [[315], [316, 317, 318], [319]], take: 0 },
  { maxPrsPerTrain: 6, order: [[315]], take: 0 },
])(
  "an initial spare at limits 5/$maxPrsPerTrain takes $take whole FIFO batches from $order",
  async ({ maxPrsPerTrain, order, take }) => {
    await using fx = await setup({
      maxParallelTrains: 2,
      trainFirst: true,
      maxBatchSize: 5,
      maxPrsPerTrain,
    });
    await assembleLargeRoot(fx);
    const ids: string[] = [];
    for (const prs of order) {
      const [first] = prs;
      if (first === undefined) throw new Error("Expected a PR");
      if (prs.length === 1) {
        ids.push(await queueWaitingBatch(fx, first));
      } else {
        const stack = await queueStack(fx, prs);
        ids.push(stack.id);
      }
    }
    const spare = await fx.claimTrain();
    expect(spare?.members.map((m) => m.members.map((p) => p.pr))).toEqual(
      take === 0 ? undefined : order.slice(0, take),
    );
    for (const id of ids.slice(take)) await expectUnassigned(fx, id);
  },
);

test.each([
  { sizes: [5, 1, 1, 4], take: [1, 2] },
  { sizes: [4, 1, 1, 1], take: [1, 2] },
  { sizes: [1, 4, 1, 1], take: [0, 2] },
  { sizes: [1, 3, 5, 1], take: [0, 3] },
  { sizes: [1, 3, 2, 1], take: [0, 2] },
  { sizes: [4, 2, 1, 1], take: [1] }, // A skipped stack leaves room for one pair.
  { sizes: [2, 2, 1, 1], take: [0] }, // Keep an already usable FIFO prefix.
  { sizes: [5, 1, 1], take: [] }, // Require two full windows.
  { sizes: [1, 3, 5, 3, 1], take: [] }, // Never reach for the fifth batch.
])(
  "an initial spare looks ahead at most two windows for $sizes",
  async ({ sizes, take }) => {
    await using fx = await setupFourBatchQueue();
    await assembleLargeRoot(fx);
    const batches: { id: string; prs: number[] }[] = [];
    let first = 315;
    for (const size of sizes) {
      const prs = Array.from({ length: size }, (_, i) => first + i);
      const batch =
        size === 1
          ? { id: await queueWaitingBatch(fx, first) }
          : await queueStack(fx, prs);
      batches.push({ id: batch.id, prs });
      first += size;
    }
    const spare = await fx.claimTrain();
    expect(spare?.members.map((m) => m.members.map((p) => p.pr))).toEqual(
      take.length === 0 ? undefined : take.map((i) => batches[i]?.prs),
    );
    const waiting = batches.filter((_, i) => !take.includes(i));
    for (const batch of waiting) await expectUnassigned(fx, batch.id);
    if (!spare) return;

    const passed = batches
      .filter((_, i) => !take.includes(i) && i < Math.max(...take))
      .map((batch) => batch.id);
    const [event] = await fx.sql<{ reason: string }[]>`
      SELECT snapshot->>'reason' AS reason FROM merge_train_events
      WHERE train_id = ${spare.id} AND revision = 1`;
    for (const batch of passed) expect(event?.reason).toContain(batch);
    if (passed.length === 0) expect(event?.reason).not.toContain("Kept");

    // Release both slots. A bypassed stack still leads the next regular train.
    await fx.sql`UPDATE merge_trains SET snapshot = snapshot || '{"state":"cancelled"}'::jsonb
    WHERE id IN ('MT-1', 'MT-2')`;
    const next = await claim(fx, "MT-3", "assemble");
    expect(next.members[0]?.batchId).toBe(waiting[0]?.id);
  },
);

test.each([
  "eviction",
  "retry",
  "polled",
  "disabled overlap",
  "one slot",
  "incident",
])("a large root cannot share with a fresh pair after %s", async (reason) => {
  await using fx = await setup({
    trainFirst: true,
    maxParallelTrains: reason === "one slot" ? 1 : 2,
    speculativeOverlap: reason !== "disabled overlap",
  });
  await queueForTrain(fx, [311, 312, 313, 314]);
  const root = await claim(fx, "MT-1", "assemble");
  await assembled(fx, root, reason === "eviction" ? "MB-4" : undefined);
  if (reason === "retry" || reason === "polled") {
    await fx.expireLease("MT-1");
    const work = await claim(fx, "MT-1", "verify");
    if (reason === "retry") {
      await fx.reportTrain(work, {
        kind: "stale-base",
        reason: "Main advanced",
        newBaseSha: commit1,
      });
      await assembled(fx, await claim(fx, "MT-1", "assemble"));
    } else {
      await fx.reportTrain(work, {
        kind: "pending",
        reason: "Still verifying",
      });
    }
  }
  if (reason === "incident") {
    await fx.sql`UPDATE merge_trains SET snapshot = snapshot || '{"incidentId":"INC-9"}'::jsonb WHERE id = 'MT-1'`;
  }
  const waiting = await queueForTrain(fx, [315, 316]);
  expect(await fx.claimTrain()).toBeNull();
  for (const batch of waiting) await expectUnassigned(fx, batch.id);
});

test("a queued recovery keeps priority over a fresh pair even before preparation", async () => {
  await using fx = await setup(
    { maxParallelTrains: 2, trainFirst: true },
    {
      activeIncident: (id, pr) => Promise.resolve(id === "INC-9" && pr === 317),
    },
  );
  await assembleLargeRoot(fx);
  const waiting = await queueForTrain(fx, [315, 316]);
  await fx.submitPr(317, "INC-9");
  expect(await fx.claimTrain()).toBeNull();
  for (const batch of waiting) await expectUnassigned(fx, batch.id);
});

test("a split's four-batch spare group cannot sponsor its own pair", async () => {
  await using fx = await setup({ maxParallelTrains: 2, maxBatchSize: 8 });
  await split(fx);
  const first = await claim(fx, "MT-2", "assemble");
  await queueForTrain(fx, [313, 314, 315, 316]);
  const spare = await claim(fx, "MT-4", "assemble");
  expect(spare.members).toHaveLength(4);
  await evictAll(fx, first);
  await evictAll(fx, await claim(fx, "MT-3", "assemble"));
  await assembled(fx, spare);
  const waiting = await queueForTrain(fx, [317, 318]);
  expect(await fx.claimTrain()).toBeNull();
  for (const batch of waiting) await expectUnassigned(fx, batch.id);
});

test("a routine root still waits for the previous root to finish", async () => {
  await using fx = await setup({ maxParallelTrains: 2 });
  await queueForTrain(fx, [311, 312]);
  const root = await claim(fx, "MT-1", "assemble");
  expect(root.members).toHaveLength(2);
  await assembled(fx, root);
  const waiting = await queueWaitingBatch(fx, 313);
  expect(await fx.claimTrain()).toBeNull();
  await expectUnassigned(fx, waiting);
});

test.each(["landed", "merged"] as const)(
  "a lone verifying split cannot share again after its spare has %s on the same base",
  async (kind) => {
    await using fx = await setup({ maxParallelTrains: 2, trainFirst: true });
    await split(fx);
    await evictAll(fx, await claim(fx, "MT-2", "assemble"));
    await assembled(fx, await claim(fx, "MT-3", "assemble"));
    await queueWaitingBatch(fx, 313);
    await assembled(fx, await claim(fx, "MT-4", "assemble"));
    await fx.expireLease("MT-4");
    await fx.reportTrain(await claim(fx, "MT-4", "verify"), verified);
    const land = await claim(fx, "MT-4", "land");
    const memberResults = land.members.map(({ batchId }) => ({
      batchId,
      status: "landed" as const,
      commits: [commit1],
    }));
    await fx.reportTrain(
      land,
      kind === "landed"
        ? { kind, reason: "Spare advanced main", memberResults }
        : { kind, mainPipeline, memberResults },
    );
    if (kind === "merged") {
      await fx.reportTrain(await claim(fx, "MT-4", "cleanup"), {
        kind: "cleaned",
      });
    }

    const waiting = await queueWaitingBatch(fx, 314);
    expect(await fx.claimTrain()).toBeNull();
    await expectUnassigned(fx, waiting);
    await fx.expireLease("MT-3");
    const verify = await claim(fx, "MT-3", "verify");
    expect(verify.siblingLandedTip).toBe(commit1);
    await fx.reportTrain(verify, {
      kind: "stale-base",
      newBaseSha: commit1,
      reason: "Main advanced",
    });
    const retry = await claim(fx, "MT-3", "assemble");
    expect(retry).toMatchObject({ attempt: 2, baseSha: commit1 });
    await expectUnassigned(fx, waiting);
  },
);

test.each([
  { state: "merged", base: trainSha, status: "landed", commits: [commit1] },
  { state: "merged", base: baseSha, status: "aborted", commits: [commit1] },
  {
    state: "merged",
    base: baseSha,
    status: "needs_action",
    commits: [commit1],
  },
  { state: "merged", base: baseSha, status: "landed", commits: [] },
  { state: "merged", base: baseSha, status: "landed", commits: [baseSha] },
  { state: "failed", base: baseSha, status: "landed", commits: [commit1] },
])(
  "a lone verifying split still shares without a proven advance ($state/$status, base $base, commits $commits)",
  async ({ state, base, status, commits }) => {
    await using fx = await setup({ maxParallelTrains: 2, trainFirst: true });
    await split(fx);
    await evictAll(fx, await claim(fx, "MT-2", "assemble"));
    await assembled(fx, await claim(fx, "MT-3", "assemble"));
    const member = { status, landedCommits: commits };
    await fx.sql`UPDATE merge_trains SET snapshot =
      snapshot || ${fx.sql.json({ state, baseSha: base })}::jsonb ||
      jsonb_build_object('members', jsonb_build_array(
        (snapshot->'members'->0) || ${fx.sql.json(member)}::jsonb))
      WHERE id = 'MT-2'`;
    const waiting = await queueWaitingBatch(fx, 313);
    const spare = await claim(fx, "MT-4", "assemble");
    expect(spare.members.map((m) => m.batchId)).toEqual([waiting]);
  },
);

test("a split that needs a new base gets to retry before more fresh work", async () => {
  await using fx = await setup({ maxParallelTrains: 2 });
  await split(fx);
  await fx.reportTrain(await claim(fx, "MT-2", "assemble"), {
    kind: "stale-base",
    newBaseSha: commit1,
    reason: "Main advanced",
  });
  const waiting = await queueWaitingBatch(fx, 313);
  await claim(fx, "MT-3", "assemble");
  const retry = await claim(fx, "MT-2", "assemble");
  expect(retry.attempt).toBe(2);
  await expectUnassigned(fx, waiting);
});

test("a split cannot admit a fresh batch around a blocked train", async () => {
  await using fx = await setup({
    maxParallelTrains: 2,
    speculativeOverlap: false,
  });
  await split(fx);
  await assembled(fx, await claim(fx, "MT-2", "assemble"));
  const waiting = await queueWaitingBatch(fx, 313);

  // Hold the other train out of the claim pool to inspect admission separately.
  for (const blocker of [
    { state: "ready" },
    { state: "landing" },
    { state: "reconciling" },
    { state: "unknown" },
    { state: "landed" },
    { state: "assembling", incidentId: "INC-9" },
  ]) {
    await fx.sql`UPDATE merge_trains
      SET snapshot = snapshot || ${fx.sql.json(blocker)}::jsonb,
          available_at = now() + interval '1 hour'
      WHERE id = 'MT-3'`;
    expect(await fx.claimTrain(), blocker.state).toBeNull();
    const batch = await fx.readBatch(waiting);
    expect(batch.trainId, blocker.state).toBeUndefined();
  }
});

test("a split that verified on old main keeps its place ahead of a newer split", async () => {
  await using fx = await setup({ maxParallelTrains: 2 });
  await assembleLargeRoot(fx);
  await queueForTrain(fx, [315, 316]);
  await assembled(fx, await claim(fx, "MT-2", "assemble"));
  await fx.expireLease("MT-1");
  const failure = { kind: "ci-failed" as const, reason: "Combined CI failed" };
  await fx.reportTrain(await claim(fx, "MT-1", "verify"), failure);
  const first = await claim(fx, "MT-3", "assemble");
  await assembled(fx, first);

  // The spare lands while MT-3 verifies. The other half starts on the new
  // base and splits again, leaving MT-5 busy and MT-6 waiting.
  await fx.expireLease("MT-2");
  await fx.reportTrain(await claim(fx, "MT-2", "verify"), verified);
  const land = await claim(fx, "MT-2", "land");
  await fx.reportTrain(land, {
    kind: "landed",
    reason: "Spare advanced main",
    memberResults: land.members.map(({ batchId }) => ({
      batchId,
      status: "landed",
      commits: [commit1],
    })),
  });
  const other = await claim(fx, "MT-4", "assemble");
  await assembled(fx, { ...other, baseSha: commit1 });
  await fx.expireLease("MT-4");
  await fx.reportTrain(await claim(fx, "MT-4", "verify"), failure);
  const busy = await claim(fx, "MT-5", "assemble");
  await fx.expireLease("MT-3");
  const stale = await claim(fx, "MT-3", "verify");
  expect(stale.siblingLandedTip).toBe(commit1);
  await fx.reportTrain(stale, {
    kind: "stale-base",
    newBaseSha: commit1,
    reason: "Main advanced during verification",
  });

  const retry = await claim(fx, "MT-3", "assemble");
  expect(retry).toMatchObject({
    attempt: 2,
    baseSha: commit1,
    members: first.members,
  });
  await evictAll(fx, busy);
  await claim(fx, "MT-6", "assemble");
});

test("a stale landing retries first without reserving the other slot", async () => {
  await using fx = await setup({ maxParallelTrains: 2 });
  await split(fx);
  await assembled(fx, await claim(fx, "MT-2", "assemble"));
  await fx.expireLease("MT-2");
  await fx.reportTrain(await claim(fx, "MT-2", "verify"), verified);
  await fx.reportTrain(await claim(fx, "MT-2", "land"), {
    kind: "stale-base",
    newBaseSha: commit1,
    reason: "Main moved before landing",
  });
  const retry = await claim(fx, "MT-2", "assemble");
  expect(retry).toMatchObject({ attempt: 2, baseSha: commit1 });
  await claim(fx, "MT-3", "assemble");
  await assembled(fx, retry);
  await fx.expireLease("MT-2");
  await claim(fx, "MT-2", "verify");
});

test.each(["single slot", "same base", "flake", "infrastructure"])(
  "a split retry keeps its usual order for %s",
  async (reason) => {
    await using fx = await setup({
      maxParallelTrains: reason === "single slot" ? 1 : 2,
      ejectEnabled: true,
    });
    await split(fx);
    await assembled(fx, await claim(fx, "MT-2", "assemble"));
    await fx.expireLease("MT-2");
    await fx.reportTrain(await claim(fx, "MT-2", "verify"), {
      kind: "stale-base",
      newBaseSha: reason === "same base" ? baseSha : commit1,
      flakeRetry: reason === "flake",
      infraRetry: reason === "infrastructure",
      reason,
    });
    const sibling = await claim(fx, "MT-3", "assemble");
    expect(sibling.attempt).toBe(1);
  },
);

test("a third train waits while two verify", async () => {
  await using fx = await setup({ maxParallelTrains: 2 });
  await split(fx);
  await assembled(fx, await claim(fx, "MT-2", "assemble"));
  await assembled(fx, await claim(fx, "MT-3", "assemble"));
  const waiting = await queueWaitingBatch(fx, 313);
  await fx.sql`INSERT INTO merge_trains(id, snapshot)
    SELECT 'MT-9', snapshot || '{"id":"MT-9","state":"assembling"}'::jsonb
    FROM merge_trains WHERE id = 'MT-3'`;
  expect(await fx.claimTrain()).toBeNull();
  await expectUnassigned(fx, waiting);
});

test("a verified train that waits to land blocks new branches", async () => {
  await using fx = await setup({ maxParallelTrains: 2 });
  await split(fx);
  await fx.sql`UPDATE merge_trains
    SET snapshot = snapshot || '{"state":"ready"}'::jsonb,
        available_at = now() + interval '1 hour'
    WHERE id = 'MT-2'`;
  expect(await fx.claimTrain()).toBeNull();
});

test("with one train allowed, the other half waits and gets no sibling tip", async () => {
  await using fx = await setup();
  await split(fx);
  await assembled(fx, await claim(fx, "MT-2", "assemble"));
  const waiting = await queueWaitingBatch(fx, 313);
  expect(await fx.claimTrain()).toBeNull();
  await expectUnassigned(fx, waiting);
  await fx.expireLease("MT-2");
  const verify = await claim(fx, "MT-2", "verify");
  expect(verify).not.toHaveProperty("siblingLandedTip");
});
