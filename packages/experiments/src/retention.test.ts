import { expect, it } from "vitest";
import { z } from "zod";
import {
  createInternalExperimentServer,
  createPublicExperimentServer,
  EXPERIMENTS_TRPC_PATH,
} from "./app.ts";
import {
  EXPERIMENTS_API_PATH,
  EXPERIMENTS_OPERATOR_HEADER,
  ExperimentRetention,
  ExperimentSchema,
  type Experiment,
} from "./contract.ts";
import { createMemoryExperimentStore } from "./store.ts";

const operator = "local-operator";
const headers = {
  authorization: "Bearer toolkit-test",
  "content-type": "application/json",
};
const plan = {
  change: "Reduce worker idle memory",
  hypothesis: "Smaller heap lowers OOM restarts",
  scope: "Background workers",
  successCriteria: "Zero OOM kills over 7 days",
  measurementMethod: "Prometheus container restarts",
};
const TrpcBatch = z.array(
  z.object({ result: z.object({ data: z.unknown() }).optional() }),
);

function createFixture(initialNow = "2026-01-01T00:00:00.000Z") {
  const store = createMemoryExperimentStore();
  let now = new Date(initialNow);
  const opts = { store, now: () => now };
  const pub = createPublicExperimentServer({
    ...opts,
    verifyOperator: () =>
      Promise.resolve({ status: 401, error: "Untrusted peer" }),
    machineToken: "toolkit-test",
  });
  const priv = createInternalExperimentServer({
    ...opts,
    operatorLogins: [operator],
    hubToken: "hub-test",
  });
  const post = (path: string, body: unknown) =>
    pub.app.request(`${EXPERIMENTS_API_PATH}${path}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
  const cmd = async (
    path: string,
    body: Record<string, unknown>,
    expected = 200,
  ): Promise<Experiment> => {
    const res = await post(path, { requestId: crypto.randomUUID(), ...body });
    expect(res.status).toBe(expected);
    return ExperimentSchema.parse(await res.json());
  };
  const draft = (title: string) =>
    cmd("", { title, owner: operator, plan, reviewDate: "2026-01-08" }, 201);
  const start = (e: Experiment) =>
    cmd(`/${e.id}/start`, { expectedRevision: e.revision });
  const discard = (e: Experiment) =>
    cmd(`/${e.id}/discard`, { expectedRevision: e.revision });
  const decide = (e: Experiment) =>
    cmd(`/${e.id}/review`, {
      expectedRevision: e.revision,
      outcome: "keep",
      rationale: "Concluded",
    });
  const decidedWith = async (
    title: string,
    suffix: "link" | "evidence",
    body: Record<string, unknown>,
  ) => {
    const running = await start(await draft(title));
    return decide(
      await cmd(`/${running.id}/${suffix}`, {
        expectedRevision: running.revision,
        ...body,
      }),
    );
  };
  const prune = async (body: Record<string, unknown> = {}) => {
    const res = await post("/retention", body);
    expect(res.status).toBe(200);
    return ExperimentRetention.result.parse(await res.json());
  };
  const findByRef = (ref: string) => {
    const { find } = store;
    return find(ref, "2026-05-01");
  };
  return {
    store,
    pub: pub.app,
    priv: priv.app,
    setNow: (iso: string) => {
      now = new Date(iso);
    },
    advanceMs: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
    post,
    cmd,
    draft,
    start,
    discard,
    decide,
    decidedWith,
    prune,
    findByRef,
  };
}

it("defaults to dry-run and protects active, recent, and linked experiments", async () => {
  const fx = createFixture();
  const oldDraft = await fx.draft("Old draft");
  const oldRunning = await fx.start(await fx.draft("Old running"));
  const tracker = await fx.decidedWith("Tracker", "link", {
    link: { kind: "tracker", issue: "AI-999" },
  });
  const flag = await fx.decidedWith("Flag", "link", {
    link: { kind: "flag", deployment: "hub/prod", key: "fast-cache" },
  });
  const prUrl = await fx.decidedWith("PR URL", "link", {
    link: {
      kind: "url",
      label: "PR #1234",
      url: "https://github.com/shepherdjerred/monorepo/pull/1234",
    },
  });
  const evLink = await fx.decidedWith("EvLink", "evidence", {
    note: "Linked PR",
    link: { kind: "tracker", issue: "AI-1001" },
  });
  const evFlag = await fx.decidedWith("EvFlag", "evidence", {
    note: "Flipped flag",
    flagChange: {
      deployment: "hub/prod",
      key: "fast-cache",
      before: "false",
      after: "true",
      revision: 3,
      changedAt: "2026-01-01T00:00:00.000Z",
    },
  });
  const noteOnly = await fx.decidedWith("Note", "evidence", {
    note: "Unlinked note",
  });
  const discarded = await fx.discard(await fx.draft("Discarded"));
  fx.setNow("2026-03-15T00:00:00.000Z");
  const recent = await fx.decide(await fx.start(await fx.draft("Recent")));
  fx.setNow("2026-05-01T00:00:00.000Z");

  const dry = await fx.prune({});
  expect(dry).toMatchObject({
    dryRun: true,
    retentionDays: 90,
    batchSize: 100,
    candidateCount: 2,
    deletedCount: 0,
    hasMore: false,
  });
  expect(await fx.findByRef(discarded.id)).not.toBeNull();

  const live = await fx.prune({ dryRun: false, retentionDays: 90 });
  expect(live).toMatchObject({
    dryRun: false,
    candidateCount: 2,
    deletedCount: 2,
    hasMore: false,
  });
  expect(new Set(live.sampleIds)).toEqual(new Set([noteOnly.id, discarded.id]));
  expect(await fx.findByRef(discarded.identifier ?? "")).toBeNull();
  for (const kept of [
    oldDraft,
    oldRunning,
    tracker,
    flag,
    prUrl,
    evLink,
    evFlag,
    recent,
  ]) {
    expect(await fx.findByRef(kept.id)).not.toBeNull();
  }
});

it("honors per-call excludeIds, bounded batches, hasMore, and sampleIds cap", async () => {
  const fx = createFixture();
  const ids: string[] = [];
  const exps: Experiment[] = [];
  for (let i = 0; i < 25; i += 1) {
    fx.advanceMs(1000);
    const e = await fx.discard(await fx.draft(`Old #${String(i)}`));
    ids.push(e.id);
    exps.push(e);
  }
  fx.setNow("2026-05-01T00:00:00.000Z");

  const largeDry = await fx.prune({ dryRun: true, batchSize: 25 });
  expect(largeDry).toMatchObject({
    candidateCount: 25,
    deletedCount: 0,
    hasMore: false,
  });
  expect(largeDry.sampleIds).toEqual(ids.slice(0, 20));

  const excl = await fx.prune({
    dryRun: false,
    batchSize: 10,
    excludeIds: [ids[0] ?? "", (exps[1]?.identifier ?? "").toLowerCase()],
  });
  expect(excl).toMatchObject({ deletedCount: 10, hasMore: true });
  expect(excl.sampleIds).toEqual(ids.slice(2, 12));
  expect(await fx.findByRef(ids[0] ?? "")).not.toBeNull();
  expect(await fx.findByRef(ids[1] ?? "")).not.toBeNull();

  const b2 = await fx.prune({ dryRun: false, batchSize: 10 });
  expect(b2).toMatchObject({ deletedCount: 10, hasMore: true });
  const b3 = await fx.prune({ dryRun: false, batchSize: 10 });
  expect(b3).toMatchObject({ deletedCount: 5, hasMore: false });
  expect(await fx.store.list({}, "2026-05-01")).toHaveLength(0);
});

it("supports tRPC retention and enforces auth and input validation", async () => {
  const fx = createFixture();
  const old = await fx.discard(await fx.draft("tRPC target"));
  fx.setNow("2026-05-01T00:00:00.000Z");

  const unauth = await fx.pub.request(`${EXPERIMENTS_API_PATH}/retention`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  expect(unauth.status).toBe(401);
  const badHub = await fx.priv.request(`${EXPERIMENTS_API_PATH}/retention`, {
    method: "POST",
    headers: {
      authorization: "Bearer hub-test",
      [EXPERIMENTS_OPERATOR_HEADER]: "stranger",
      "content-type": "application/json",
    },
    body: "{}",
  });
  expect(badHub.status).toBe(403);
  for (const invalid of [
    { retentionDays: 0 },
    { retentionDays: 3651 },
    { batchSize: 0 },
    { batchSize: 501 },
    { excludeIds: ["bad-ref"] },
    { extra: true },
  ]) {
    const res = await fx.post("/retention", invalid);
    expect(res.status).toBe(400);
  }
  const wrongType = await fx.pub.request(`${EXPERIMENTS_API_PATH}/retention`, {
    method: "POST",
    headers: {
      authorization: "Bearer toolkit-test",
      "content-type": "text/plain",
    },
    body: "{}",
  });
  expect(wrongType.status).toBe(415);

  const callTrpc = async (input: Record<string, unknown>) => {
    const res = await fx.pub.request(
      `${EXPERIMENTS_TRPC_PATH}/experiments.retention?batch=1`,
      { method: "POST", headers, body: JSON.stringify({ 0: input }) },
    );
    expect(res.status).toBe(200);
    const batch = TrpcBatch.parse(await res.json());
    return ExperimentRetention.result.parse(batch[0]?.result?.data);
  };
  expect(await callTrpc({})).toMatchObject({
    dryRun: true,
    candidateCount: 1,
    deletedCount: 0,
    sampleIds: [old.id],
  });
  expect(await callTrpc({ dryRun: false })).toMatchObject({
    dryRun: false,
    deletedCount: 1,
    hasMore: false,
    sampleIds: [old.id],
  });
  expect(await fx.findByRef(old.id)).toBeNull();
});
