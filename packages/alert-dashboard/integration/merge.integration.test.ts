import {
  MergeClaimResponseSchema,
  MergeStatusSchema,
  MergeListSchema,
  MergeTimingSchema,
  type MergeMainPipeline,
  type MergeOutcome,
  type MergeWork,
} from "@shepherdjerred/ops-model/merge.ts";
import { woodpeckerPipelineLink } from "@shepherdjerred/ops-model/tool-links.ts";
import { expect, test } from "vitest";
import { migrateMerge } from "@shepherdjerred/merge/migrate";
import {
  createMergeTestDb,
  MERGE_BASE_PATH as base,
  MERGE_INTERNAL_PATH as internal,
  MERGE_OPERATOR_HEADERS as operator,
  mountMergeTestApp,
} from "./merge-fixture.ts";

const workerToken = crypto.randomUUID();
const producerToken = crypto.randomUUID();
const mainPipeline = {
  id: 42,
  url: woodpeckerPipelineLink(42).url,
  status: "success" as const,
  duplicateCount: 0,
  urls: [woodpeckerPipelineLink(42).url],
  reason: "Published the exact main tip",
};
const auth = { Authorization: "Bearer " + workerToken };
const uuid = () => crypto.randomUUID();
const member = (pr: number) => ({ pr, headSha: "a".repeat(40) });
const single = (pr: number) => ({
  requestId: uuid(),
  mode: "single",
  members: [member(pr)],
});
const ready: MergeOutcome = {
  kind: "ready",
  prepared: {
    baseSha: "b".repeat(40),
    treeSha: "c".repeat(40),
    stackNumber: null,
  },
};

async function setup() {
  const { handle, sql } = await createMergeTestDb();
  await migrateMerge(sql);
  const open = new Set(["INC-5"]);
  function server() {
    const { app, module, post } = mountMergeTestApp({
      databaseUrl: handle.url,
      workerToken,
      producerTokens: { "ci-image-pin": producerToken },
      activeIncident: (id, pr) => Promise.resolve(open.has(id) && pr === 2),
    });
    async function claim(requestId = uuid()) {
      const response = await post(internal + "/claim", { requestId }, auth);
      expect(response.status).toBe(200);
      return MergeClaimResponseSchema.parse(await response.json()).work;
    }
    async function work(kind: MergeWork["kind"]) {
      const item = await claim();
      if (!item) throw new Error("Expected work " + kind);
      expect(item.kind).toBe(kind);
      return item;
    }
    async function status(path: string, input?: unknown) {
      const response = await (input === undefined
        ? app.request(path, { headers: operator })
        : post(path, input));
      expect(response.status).toBe(200);
      return MergeStatusSchema.parse(await response.json());
    }
    function finish(
      { id, attempt, revision }: MergeWork,
      outcome: MergeOutcome,
      requestId = uuid(),
    ) {
      return post(
        internal + "/result",
        { requestId, id, attempt, revision, outcome },
        auth,
      );
    }
    async function report(item: MergeWork, outcome: MergeOutcome) {
      const response = await finish(item, outcome);
      expect(response.status).toBe(200);
      return MergeStatusSchema.parse(await response.json());
    }
    return { app, module, post, claim, work, status, finish, report };
  }
  const first = server();
  const second = server();
  return {
    first,
    second,
    open,
    sql,
    async [Symbol.asyncDispose]() {
      await first.module.close?.();
      await second.module.close?.();
      await sql.close();
      await handle.drop();
    },
  };
}

test("isolated operator and worker credentials cannot substitute for each other", async () => {
  await using fixture = await setup();
  const { app, post } = fixture.first;
  await expect(app.request("/readyz/merge")).resolves.toMatchObject({
    status: 200,
  });
  await expect(app.request(base)).resolves.toMatchObject({ status: 403 });
  await expect(post(base, single(1), auth)).resolves.toMatchObject({
    status: 403,
  });
  await expect(
    post(internal + "/claim", { requestId: uuid() }),
  ).resolves.toMatchObject({ status: 401 });
  await expect(
    post(internal + "/result", {}, { Authorization: "Bearer viewer" }),
  ).resolves.toMatchObject({ status: 401 });
  await expect(
    post(base, { ...single(1), state: "ready" }),
  ).resolves.toMatchObject({ status: 400 });
  await expect(
    post(base, { ...single(1), incidentId: "INC-6" }),
  ).resolves.toMatchObject({ status: 409 });
  await expect(
    post(base, {
      ...single(1),
      mode: "atomic",
      members: [member(1), member(1)],
    }),
  ).resolves.toMatchObject({ status: 400 });
});

test("two Hub replicas reserve once, rotate pending work and reject stale results", async () => {
  await using fixture = await setup();
  const { first, second } = fixture;
  const submission = single(1);
  const [a, b] = await Promise.all([
    first.status(base, submission),
    second.status(base, single(1)),
  ]);
  expect(a.id).toBe(b.id);
  await expect(
    second.post(base, { ...single(2), requestId: submission.requestId }),
  ).resolves.toMatchObject({ status: 409 });
  await expect(
    second.post(base, {
      ...single(2),
      mode: "atomic",
      members: [member(2), member(1)],
    }),
  ).resolves.toMatchObject({ status: 409 });
  const other = await first.status(base, single(2));
  expect(other.queuePosition).toBe(2);
  const pending = await second.work("prepare");
  expect(pending.id).toBe(a.id);
  const resultId = uuid();
  const outcome = { kind: "pending", reason: "CI running" } as const;
  await expect(first.finish(pending, outcome, resultId)).resolves.toMatchObject(
    { status: 200 },
  );
  await expect(
    second.finish(pending, outcome, resultId),
  ).resolves.toMatchObject({ status: 200 });
  await expect(second.finish(pending, ready)).resolves.toMatchObject({
    status: 409,
  });
  const work = await first.work("prepare");
  expect(work.id).toBe(other.id);
  await first.report(work, ready);
  const claims = await Promise.all([first.claim(), second.claim()]);
  expect(claims.filter((item) => item?.kind === "dispatch")).toHaveLength(1);
  expect(claims).toContain(null);
});

test("a lost dispatch receipt fences main across restarts and only readback can release it", async () => {
  await using fixture = await setup();
  const { first, second, sql } = fixture;
  const { id } = await first.status(base, single(3));
  await first.report(await first.work("prepare"), ready);
  const requestId = uuid();
  await expect(first.claim(requestId)).resolves.toMatchObject({
    kind: "dispatch",
  });
  expect(await second.claim(requestId)).toBeNull();
  const path = base + "/" + id;
  await expect(
    second.post(path + "/cancel", {
      requestId: uuid(),
      expectedAttempt: 1,
    }),
  ).resolves.toMatchObject({ status: 409 });
  await sql`UPDATE merge_batches SET available_at = now() WHERE id = ${id}`;
  const lost = await second.work("reconcile");
  const unresolved = await second.report(lost, {
    kind: "unknown",
    reason: "GitHub timed out",
  });
  expect(unresolved.needsAction).toBe(true);
  await expect(
    first.post(path + "/retry", {
      requestId: uuid(),
      expectedAttempt: 1,
    }),
  ).resolves.toMatchObject({ status: 409 });
  await first.status(base, single(4));
  await second.report(await first.work("prepare"), ready);
  expect(await first.claim()).toBeNull();
  await sql`UPDATE merge_batches SET available_at = now() WHERE id = ${id}`;
  const check = await second.work("reconcile");
  await expect(
    first.finish(check, {
      kind: "rejected",
      reason: "No known request",
    }),
  ).resolves.toMatchObject({ status: 409 });
  const merged = await second.report(check, {
    kind: "merged",
    mainPipeline,
    commits: ["d".repeat(40)],
  });
  expect(merged.terminal).toBe(true);
  await expect(first.status(path + "?after=1")).resolves.toMatchObject({
    state: "merged",
  });
  await expect(first.work("dispatch")).resolves.not.toMatchObject({ id });
});

test("multi-PR retries preserve order, one commit per member, immutable attempts and passive waits", async () => {
  await using fixture = await setup();
  const { first, second, sql } = fixture;
  const members = [member(21), member(22)];
  const batch = await first.status(base, {
    requestId: uuid(),
    mode: "atomic",
    members,
  });
  const path = base + "/" + batch.id;
  const waiting = second.status(path + "?after=0");
  const work = await first.work("prepare");
  await first.report(work, {
    kind: "needs-action",
    affectedPr: 22,
    reason: "Resolve conflict",
  });
  await expect(waiting).resolves.toMatchObject({ affectedPr: 22 });
  const list = await first.app.request(base + "?needsAction=true", {
    headers: operator,
  });
  expect(
    MergeListSchema.parse(await list.json()).items.map((item) => item.id),
  ).toEqual([batch.id]);
  const after = second.status(path + "?after=1");
  const retry = {
    requestId: uuid(),
    expectedAttempt: 1,
    members: [member(21), { pr: 22, headSha: "e".repeat(40) }],
  };
  await expect(
    first.post(path + "/retry", {
      ...retry,
      members: members.toReversed(),
    }),
  ).resolves.toMatchObject({ status: 409 });
  await expect(first.status(path + "/retry", retry)).resolves.toMatchObject({
    attempt: 2,
  });
  await expect(second.status(path + "/retry", retry)).resolves.toMatchObject({
    attempt: 2,
  });
  await expect(
    first.post(path + "/cancel", {
      requestId: uuid(),
      expectedAttempt: 1,
    }),
  ).resolves.toMatchObject({ status: 409 });
  const next = await first.work("prepare");
  expect(next.members).toEqual(retry.members);
  await first.report(next, {
    kind: "ready",
    prepared: { ...ready.prepared, stackNumber: 15 },
  });
  await first.report(await first.work("dispatch"), {
    kind: "submitted",
    githubRequestId: "provider-id",
  });
  const readback = await first.work("reconcile");
  expect(readback.githubRequestId).toBe("provider-id");
  await expect(
    first.finish(readback, {
      kind: "merged",
      commits: ["d".repeat(40)],
    }),
  ).resolves.toMatchObject({ status: 409 });
  await first.report(readback, {
    kind: "merged",
    mainPipeline,
    commits: ["d".repeat(40), "e".repeat(40)],
  });
  await expect(after).resolves.toMatchObject({ state: "merged" });
  const events = await sql<
    unknown[]
  >`SELECT DISTINCT attempt FROM merge_events ORDER BY attempt`;
  expect([...events]).toEqual([{ attempt: 1 }, { attempt: 2 }]);
  const timing = await first.app.request(path + "/timing", {
    headers: operator,
  });
  const report = MergeTimingSchema.parse(await timing.json());
  expect(report.attempts.map((item) => item.state)).toEqual([
    "needs-action",
    "merged",
  ]);
  expect(report.attempts[1]?.tipSha).toBe("e".repeat(40));
  expect(report.attempts[1]?.deployMs).toBeNull();
});

test("a verified active recovery PR goes first without bypassing preparation", async () => {
  await using fixture = await setup();
  const { first, open } = fixture;
  await first.status(base, single(1));
  const incident = await first.status(base, {
    ...single(2),
    incidentId: "INC-5",
  });
  const prepared = await first.work("prepare");
  expect(prepared.id).toBe(incident.id);
  expect(prepared.recovery).toEqual({
    incidentId: "INC-5",
    ...member(2),
    baseSha: null,
  });
  await first.report(prepared, ready);
  open.clear();
  expect(await first.claim()).toBeNull();
  const path = base + "/" + incident.id;
  await expect(first.status(path)).resolves.toMatchObject({
    state: "needs-action",
  });
  await expect(
    first.status(path + "/cancel", {
      requestId: uuid(),
      expectedAttempt: 1,
    }),
  ).resolves.toMatchObject({ terminal: true });
  await expect(first.status(base, single(2))).resolves.not.toMatchObject({
    id: incident.id,
  });
});

test("recovery dispatch binds the incident to the verified PR, head and main", async () => {
  await using fixture = await setup();
  const { first } = fixture;
  await expect(
    first.post(base, { ...single(1), incidentId: "INC-5" }),
  ).resolves.toMatchObject({ status: 409 });
  await first.status(base, { ...single(2), incidentId: "INC-5" });
  await first.report(await first.work("prepare"), ready);
  const dispatch = await first.work("dispatch");
  expect(dispatch.recovery).toEqual({
    incidentId: "INC-5",
    ...member(2),
    baseSha: ready.prepared.baseSha,
  });
});

test("five ready singles produce a measured candidate without silently rewriting any PR", async () => {
  await using fixture = await setup();
  const { first, sql } = fixture;
  for (const pr of [100, 101, 102, 103, 104])
    await first.status(base, single(pr));
  for (let count = 0; count < 5; count++)
    await first.report(await first.work("prepare"), ready);
  const candidates = await sql<
    unknown[]
  >`SELECT jsonb_array_length(members) AS size FROM merge_candidates`;
  expect([...candidates]).toEqual([{ size: 5 }]);
  const response = await first.app.request(base + "/MB-1/timing", {
    headers: operator,
  });
  const timing = MergeTimingSchema.parse(await response.json());
  expect(timing.attempts[0]?.candidateCount).toBe(1);
  await expect(first.work("dispatch")).resolves.toMatchObject({
    members: [member(100)],
  });
});

test("producer grants are submit-only, single PR and bound by the server", async () => {
  await using fixture = await setup();
  const { first } = fixture;
  const headers = { Authorization: "Bearer " + producerToken };
  const endpoint = internal + "/submit";
  await expect(first.post(endpoint, single(1), auth)).resolves.toMatchObject({
    status: 401,
  });
  await expect(
    first.post(internal + "/claim", { requestId: uuid() }, headers),
  ).resolves.toMatchObject({ status: 401 });
  await expect(
    first.post(endpoint, { ...single(1), incidentId: "INC-5" }, headers),
  ).resolves.toMatchObject({ status: 403 });
  await expect(
    first.post(
      endpoint,
      { ...single(1), mode: "atomic", members: [member(1), member(2)] },
      headers,
    ),
  ).resolves.toMatchObject({ status: 403 });
  await expect(
    first.post(endpoint, { ...single(1), producer: "link-rot" }, headers),
  ).resolves.toMatchObject({ status: 400 });
  await expect(first.post(endpoint, single(1), headers)).resolves.toMatchObject(
    { status: 200 },
  );
  const work = await first.work("prepare");
  expect(work.producer).toBe("ci-image-pin");
  await expect(
    first.report(work, { kind: "unauthorized", reason: "Wrong branch" }),
  ).resolves.toMatchObject({ state: "cancelled", terminal: true });
  const operatorWork = await first.status(base, single(1));
  expect(operatorWork.id).not.toBe(work.id);
});

test("landing releases main and wakes observers independently of exact-tip publication", async () => {
  await using fixture = await setup();
  const { first, sql } = fixture;
  expect(await first.claim()).toBeNull();
  const receipts = await sql<unknown[]>`SELECT * FROM merge_requests`;
  expect(receipts).toHaveLength(0);
  const { id } = await first.status(base, single(10));
  await first.report(await first.work("prepare"), ready);
  const commits = ["e".repeat(40)];
  const landed = await first.report(await first.work("dispatch"), {
    kind: "landed",
    commits,
    reason: "Waiting for main CI",
  });
  expect(landed.terminal).toBe(true);
  expect(landed.queuePosition).toBeNull();
  await first.status(base, single(11));
  await first.report(await first.work("prepare"), ready);
  await expect(first.work("dispatch")).resolves.not.toMatchObject({ id });
  await sql`UPDATE merge_batches SET available_at = now() WHERE id = ${id}`;
  const proof = await first.work("reconcile");
  expect(proof.landedCommits).toEqual(commits);
  await expect(
    first.finish(proof, { kind: "merged", commits }),
  ).resolves.toMatchObject({ status: 409 });
  await expect(
    first.finish(proof, {
      kind: "merged",
      commits: ["f".repeat(40)],
      mainPipeline,
    }),
  ).resolves.toMatchObject({ status: 409 });
  const settled = await first.report(proof, {
    kind: "merged",
    commits,
    mainPipeline: { ...mainPipeline, status: "failed", reason: "Build failed" },
  });
  expect(settled.needsAction).toBe(true);
  expect(settled.terminal).toBe(true);
  expect(settled.landedAt).toBe(landed.landedAt);
});

async function seedMergedMainProof(
  fixture: Awaited<ReturnType<typeof setup>>,
  options: {
    pr: number;
    commitPad: string;
    pipeline: MergeMainPipeline;
  },
) {
  const { first, sql } = fixture;
  const { id } = await first.status(base, single(options.pr));
  await first.report(await first.work("prepare"), ready);
  const commits = [
    String(options.pr).padStart(40, options.commitPad).slice(0, 40),
  ];
  await first.report(await first.work("dispatch"), {
    kind: "landed",
    commits,
    reason: "Waiting",
  });
  await sql`UPDATE merge_batches SET available_at = now() WHERE id = ${id}`;
  const settled = await first.report(await first.work("reconcile"), {
    kind: "merged",
    commits,
    mainPipeline: options.pipeline,
  });
  expect(settled.needsAction).toBe(true);
  return id;
}

test("migrateMerge clears legacy proof-scan-limit ambiguous rows while preserving competing verdicts", async () => {
  await using fixture = await setup();
  const { first, sql } = fixture;
  const scanLimitId = await seedMergedMainProof(fixture, {
    pr: 30,
    commitPad: "a",
    pipeline: {
      ...mainPipeline,
      status: "ambiguous",
      reason:
        "Main push history exceeds the proof scan limit. Inspect Woodpecker directly.",
    },
  });
  const competingId = await seedMergedMainProof(fixture, {
    pr: 31,
    commitPad: "a",
    pipeline: {
      ...mainPipeline,
      status: "ambiguous",
      reason:
        "Competing exact main push verdicts. Inspect all publication attempts.",
    },
  });
  await migrateMerge(sql);
  await migrateMerge(sql);
  expect(await first.status(`${base}/${scanLimitId}`)).toMatchObject({
    needsAction: false,
  });
  expect(await first.status(`${base}/${competingId}`)).toMatchObject({
    needsAction: true,
  });
});

test("stale failed merged rows rotate across backfill ticks and clear idempotently via covered-main", async () => {
  await using fixture = await setup();
  const { first, second } = fixture;
  const finishMerged = (
    pr: number,
    status: "failed" | "ambiguous",
    pipelineId?: number,
  ) =>
    seedMergedMainProof(fixture, {
      pr,
      commitPad: "c",
      pipeline: {
        ...mainPipeline,
        ...(pipelineId === undefined
          ? { id: undefined, url: undefined, urls: [] }
          : {
              id: pipelineId,
              url: woodpeckerPipelineLink(pipelineId).url,
              urls: [woodpeckerPipelineLink(pipelineId).url],
            }),
        status,
        reason:
          status === "failed"
            ? "Exact main push did not finish successfully (failure)"
            : "Competing exact main push verdicts. Inspect all publication attempts.",
      },
    });

  // Seed 6 historical merged:failed rows with pipeline IDs, 1 without a pipeline ID (NULLS LAST), and 1 ambiguous row.
  const failedIds: string[] = [];
  for (let i = 0; i < 6; i++) {
    failedIds.push(await finishMerged(50 + i, "failed", 100 + i));
  }
  const nullPipelineId = await finishMerged(56, "failed");
  const ambiguousId = await finishMerged(70, "ambiguous", 99);

  // Legacy worker without capability header never sees staleMainProofs or advances the cursor.
  const legacyClaim = await first.post(
    internal + "/claim",
    { requestId: uuid() },
    auth,
  );
  expect(legacyClaim.status).toBe(200);
  expect(
    MergeClaimResponseSchema.parse(await legacyClaim.json()).staleMainProofs,
  ).toBeUndefined();

  const capableHeaders = {
    ...auth,
    "X-Merge-Capabilities": "stale-main-proofs",
  };

  // Capable worker sees at most 5 merged:failed rows (oldest pipeline first), never ambiguous.
  const capableClaim = await first.post(
    internal + "/claim",
    { requestId: uuid() },
    capableHeaders,
  );
  expect(capableClaim.status).toBe(200);
  expect(
    MergeClaimResponseSchema.parse(
      await capableClaim.json(),
    ).staleMainProofs?.map((item) => item.id),
  ).toEqual(failedIds.slice(0, 5));

  // Even when none of the oldest 5 rows are cleared, the next claim (even on a second Hub replica)
  // advances past them via the persisted cursor so newer and NULL-pipeline-ID rows are not starved.
  const rotatedClaim = await second.post(
    internal + "/claim",
    { requestId: uuid() },
    capableHeaders,
  );
  expect(rotatedClaim.status).toBe(200);
  expect(
    MergeClaimResponseSchema.parse(
      await rotatedClaim.json(),
    ).staleMainProofs?.map((item) => item.id),
  ).toEqual([failedIds[5], nullPipelineId]);

  // After reaching the end of the backlog, the following claim wraps back to the beginning.
  const wrappedClaim = await first.post(
    internal + "/claim",
    { requestId: uuid() },
    capableHeaders,
  );
  expect(wrappedClaim.status).toBe(200);
  expect(
    MergeClaimResponseSchema.parse(
      await wrappedClaim.json(),
    ).staleMainProofs?.map((item) => item.id),
  ).toEqual(failedIds.slice(0, 5));

  // Clearing a failed row preserves original mainPipeline evidence and flips needsAction to false.
  const coveredBy = {
    id: 200,
    url: woodpeckerPipelineLink(200).url,
    commit: "e".repeat(40),
  };
  const coverRequestId = uuid();
  const coveredRes = await first.post(
    internal + "/covered-main",
    { requestId: coverRequestId, id: failedIds[0], coveredBy },
    auth,
  );
  expect(coveredRes.status).toBe(200);
  const covered = MergeStatusSchema.parse(await coveredRes.json());
  expect(covered.needsAction).toBe(false);
  expect(covered.mainPipeline).toMatchObject({
    id: 100,
    url: woodpeckerPipelineLink(100).url,
    urls: [woodpeckerPipelineLink(100).url],
    status: "covered-by-later-main",
    coveredBy,
    reason:
      "Covered by later green main pipeline #200 (was: Exact main push did not finish successfully (failure))",
  });

  // Replay with same requestId and repeat with new requestId are both idempotent.
  const replayRes = await first.post(
    internal + "/covered-main",
    { requestId: coverRequestId, id: failedIds[0], coveredBy },
    auth,
  );
  expect(replayRes.status).toBe(200);
  const repeatRes = await first.post(
    internal + "/covered-main",
    { requestId: uuid(), id: failedIds[0], coveredBy },
    auth,
  );
  expect(repeatRes.status).toBe(200);

  // Ambiguous rows are never cleared through covered-main.
  const ambiguousRes = await first.post(
    internal + "/covered-main",
    { requestId: uuid(), id: ambiguousId, coveredBy },
    auth,
  );
  expect(ambiguousRes.status).toBe(409);

  // Continuing from the persisted cursor surfaces the remaining tail, then wraps to the remaining head.
  const tailClaim = await first.post(
    internal + "/claim",
    { requestId: uuid() },
    capableHeaders,
  );
  expect(
    MergeClaimResponseSchema.parse(await tailClaim.json()).staleMainProofs?.map(
      (item) => item.id,
    ),
  ).toEqual([failedIds[5], nullPipelineId]);

  const headAfterClear = await first.post(
    internal + "/claim",
    { requestId: uuid() },
    capableHeaders,
  );
  expect(
    MergeClaimResponseSchema.parse(
      await headAfterClear.json(),
    ).staleMainProofs?.map((item) => item.id),
  ).toEqual(failedIds.slice(1, 6));
});
