import type { MergeTrainWork } from "@shepherdjerred/ops-model/merge-train.ts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { TrainLandIO } from "#lib/merge/train-land.ts";
import { checkoutOomRetry } from "#lib/merge/train-verify.ts";
import {
  runMergeTrainWork,
  trainWorkerAdapter,
} from "#lib/merge/train-worker.ts";
import {
  WoodpeckerPipelineSchema,
  type WoodpeckerPipeline,
} from "#lib/woodpecker/ci.ts";

const BASE = "a".repeat(40);
const LANDED = "b".repeat(40);
const TRAIN_SHA = "8".repeat(40);
const PIPELINE_URL = "https://woodpecker.sjer.red/repos/1/pipeline/920";

const work: MergeTrainWork = {
  id: "MT-3",
  attempt: 1,
  revision: 3,
  flakeRetries: 0,
  flakeRetryEnabled: true,
  kind: "verify",
  baseSha: BASE,
  branchName: "merge-train/MT-3-a1",
  trainSha: TRAIN_SHA,
  siblingLandedTip: LANDED,
  members: [
    {
      batchId: "MB-7",
      members: [{ pr: 7, headSha: "1".repeat(40) }],
      status: "included",
      expectedTreeSha: "2".repeat(40),
      githubRequestId: null,
      landedCommits: [],
    },
  ],
};

type Observation = {
  train?: Partial<MergeTrainWork>;
  pipeline?: Partial<WoodpeckerPipeline>;
  next?: Partial<WoodpeckerPipeline>;
  head?: string;
  red?: boolean;
  cancel?: "missing" | "rejected";
};

function io(
  status: string,
  ciComplete: string,
  main = LANDED,
  observed: Observation = {},
) {
  const cancelTrainPipeline = vi.fn(() => Promise.resolve());
  const value: TrainLandIO = {
    main: () => Promise.resolve(main),
    mainStatus: () =>
      Promise.resolve({
        headSha: observed.head ?? main,
        latest: null,
        lastVerdict: null,
        state: observed.red === true ? "red" : "green",
        url: null,
      }),
    mergeCommit: () => Promise.resolve(null),
    trainPipeline: () =>
      Promise.resolve({
        url: PIPELINE_URL,
        pipeline: {
          number: 920,
          commit: TRAIN_SHA,
          status,
          started: 60,
          finished: status === "running" ? 0 : 120,
          workflows: [
            {
              name: "verify",
              state: status === "failure" ? "failure" : "success",
            },
            { name: "ci-complete", state: ciComplete },
          ],
          ...observed.pipeline,
        },
      }),
    cancelTrainPipeline,
    record: () => Promise.resolve(true),
    read: () => Promise.resolve({}),
    send: () => Promise.resolve(new Response(null, { status: 204 })),
    put: () => Promise.reject(new Error("nothing may land here")),
  };
  return { value, cancelTrainPipeline };
}

function runs(...workflows: WoodpeckerPipeline["workflows"]): Observation {
  return { pipeline: { workflows } };
}

async function observeRun(input: Observation) {
  const train: MergeTrainWork = { ...work, ejectEnabled: true, ...input.train };
  const { value, cancelTrainPipeline } = io(
    "running",
    "pending",
    LANDED,
    input,
  );
  if (input.cancel === "missing") delete value.cancelTrainPipeline;
  if (input.next !== undefined) {
    const read = value.trainPipeline;
    let first = true;
    value.trainPipeline = async (branch, sha) => {
      const found = await read(branch, sha);
      if (first || found === null) {
        first = false;
        return found;
      }
      return { ...found, pipeline: { ...found.pipeline, ...input.next } };
    };
  }
  if (input.cancel === "rejected")
    cancelTrainPipeline.mockRejectedValueOnce(new Error("refused"));
  const send = vi.fn(value.send);
  const outcome = await runMergeTrainWork(train, { ...value, send });
  return { outcome, cancelTrainPipeline, send, train };
}

describe("a sibling lands before the new verification has settled", () => {
  const now = 1_800_000_000;
  const step = {
    id: 1,
    pid: 1,
    name: "verify",
    state: "running",
    exit_code: 0,
  };
  const verify = { name: "verify", state: "running", children: [step] };
  const complete = { name: "ci-complete", state: "pending" };
  const gates = { name: "train-gates", state: "success" };
  function stepEvidence(change: Partial<typeof step> & { error?: string }) {
    return runs(
      { ...verify, children: [{ ...step, ...change }] },
      complete,
      gates,
    );
  }
  const pair = [
    ...work.members,
    ...work.members.map((member) => ({
      ...member,
      batchId: "MB-8",
      members: [{ pr: 8, headSha: "3".repeat(40) }],
    })),
  ];

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(now * 1000);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function observe(input: Observation) {
    return observeRun({
      ...input,
      pipeline: {
        created: now - 270,
        workflows: [verify, complete, gates],
        errors: [{ message: "lint", is_warning: true }],
        ...input.pipeline,
      },
    });
  }

  test.each<[string, Observation]>([
    ["a lone PR without attribution", runs(verify, complete)],
    [
      "a second attempt after attribution",
      {
        train: { attempt: 2, branchName: "merge-train/MT-3-a2", members: pair },
      },
    ],
  ])("reassembles %s at the age limit", async (_label, input) => {
    const { outcome, cancelTrainPipeline, train } = await observe(input);
    expect(outcome).toEqual({
      kind: "stale-base",
      newBaseSha: LANDED,
      reason: expect.stringContaining("920"),
    });
    expect(cancelTrainPipeline.mock.calls).toEqual([
      [train.branchName, TRAIN_SHA, 920],
    ]);
  });

  test.each<[string, Observation]>([
    ["old", { pipeline: { created: now - 271 } }],
    ["future", { pipeline: { created: now + 1 } }],
    ["undated", { pipeline: { created: undefined } }],
    ["zero timestamp", { pipeline: { created: 0 } }],
    ["rerun", { pipeline: { rerun_count: 1 } }],
    ["new run during the main check", { next: { number: 921 } }],
    ["failure during the main check", { next: { status: "failure" } }],
    [
      "finalizer running",
      runs(verify, { ...complete, state: "running" }, gates),
    ],
    ["duplicate verification", runs(verify, verify, complete, gates)],
    ["legacy retry accounting", { train: { ejectEnabled: undefined } }],
    [
      "third attempt",
      { train: { attempt: 3, branchName: "merge-train/MT-3-a3" } },
    ],
    ["infra retry", { train: { infraRetries: 1 } }],
    ["flake retry", { train: { flakeRetries: 1 } }],
    ["recovery", { train: { incidentId: "INC-1" } }],
    ["red main", { red: true }],
    ["different main verdict", { head: BASE }],
    ["no cancel capability", { cancel: "missing" }],
    ["pipeline error", { pipeline: { errors: [{ is_warning: false }] } }],
    ["unknown diagnostic", { pipeline: { errors: [null] } }],
    [
      "missing gates for a pair",
      { train: { members: pair }, ...runs(verify, complete) },
    ],
    [
      "unfinished gates",
      runs(verify, complete, { ...gates, state: "running" }),
    ],
    ["missing completion workflow", runs(verify, gates)],
    ["settled verify", runs({ ...verify, state: "success" }, complete, gates)],
    ["workflow error", runs({ ...verify, error: "failed" }, complete, gates)],
    ["step failure", stepEvidence({ state: "failure" })],
    ["step diagnostic", stepEvidence({ error: "diagnostic" })],
    ["nonzero exit", stepEvidence({ exit_code: 1 })],
  ])("keeps the original CI for %s", async (_label, input) => {
    const { outcome, cancelTrainPipeline, send } = await observe(input);
    expect(outcome.kind).toBe("pending");
    expect(cancelTrainPipeline).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  test("a rejected cancellation leaves the branch and verification intact", async () => {
    const { outcome, cancelTrainPipeline, send } = await observe({
      cancel: "rejected",
    });
    expect(outcome.kind).toBe("pending");
    expect(cancelTrainPipeline.mock.calls).toEqual([
      [work.branchName, TRAIN_SHA, 920],
    ]);
    expect(send).not.toHaveBeenCalled();
  });
});

function checkoutFixture() {
  const uuid = "01MAYQW4GC2KTQ258R85FE0M1X";
  const clone = {
    id: 2,
    pid: 2,
    uuid,
    name: "clone",
    type: "clone",
    state: "failure",
    exit_code: 137,
    error: `uuid=${uuid}: received oom kill`,
  };
  const lane = {
    name: "playwright-apps-e2e",
    state: "failure",
    finished: 500,
    children: [clone],
  };
  const verify = { name: "verify", state: "running" };
  const complete = { name: "ci-complete", state: "pending" };
  const running = WoodpeckerPipelineSchema.parse({
    number: 920,
    commit: TRAIN_SHA,
    event: "push",
    branch: work.branchName,
    ref: "refs/heads/merge-train/MT-3-a1",
    status: "running",
    errors: [{ is_warning: true }],
    workflows: [lane, verify, complete],
  });
  const interrupted = {
    name: "verify",
    state: "killed",
    children: [
      {
        id: 3,
        pid: 3,
        name: "verify",
        state: "killed",
        exit_code: 0,
        error: "Canceled",
      },
    ],
  };
  const killed = {
    ...running,
    status: "killed",
    workflows: [lane, interrupted, { ...complete, state: "skipped" }],
  };
  const finalStep = {
    id: 4,
    pid: 4,
    name: "ci-complete",
    type: "commands",
    state: "failure",
    exit_code: 1,
  };
  const aggregate = {
    name: "ci-complete",
    state: "failure",
    started: 600,
    children: [finalStep],
  };
  return {
    uuid,
    clone,
    lane,
    verify,
    running,
    interrupted,
    killed,
    finalStep,
    aggregate,
  };
}

describe("checkout OOM in an ordinary Merge Train", () => {
  const {
    uuid,
    clone,
    lane,
    verify,
    running,
    interrupted,
    killed,
    finalStep,
    aggregate,
  } = checkoutFixture();

  test("stops only the observed run on red, holds its branch, then retries after recovery", async () => {
    const active = await observeRun({ red: true, pipeline: running });
    expect(active.outcome).toMatchObject({
      kind: "pending",
      reason: expect.stringContaining("Main is red"),
      pipelineUrl: expect.stringContaining("920"),
    });
    expect(active.cancelTrainPipeline.mock.calls).toEqual([
      [work.branchName, TRAIN_SHA, 920],
    ]);
    expect(active.send).not.toHaveBeenCalled();

    const held = await observeRun({ red: true, pipeline: killed });
    expect(held.outcome.kind).toBe("pending");
    expect(held.cancelTrainPipeline).not.toHaveBeenCalled();
    expect(held.send).not.toHaveBeenCalled();

    const result = await observeRun({
      pipeline: killed,
      train: { infraRetries: 1 },
    });
    expect(result.outcome).toEqual({
      kind: "stale-base",
      newBaseSha: LANDED,
      infraRetry: true,
      reason: expect.stringMatching(/checkout.*3\/3/u),
    });
    expect(result.cancelTrainPipeline).not.toHaveBeenCalled();
    expect(result.send).toHaveBeenCalledOnce();
  });

  test("retries a terminal failure without canceling a later run", async () => {
    const pipeline = {
      ...running,
      status: "failure",
      workflows: [aggregate, lane],
    };
    const result = await observeRun({ pipeline });
    expect(result.outcome).toMatchObject({
      kind: "stale-base",
      infraRetry: true,
    });
    expect(result.cancelTrainPipeline).not.toHaveBeenCalled();
    const raced = await observeRun({ pipeline, next: { number: 921 } });
    expect(raced.outcome.kind).toBe("pending");
    expect(raced.send).not.toHaveBeenCalled();
  });

  test.each([
    { started: 499 },
    { error: "provider error" },
    { children: [] },
    { children: [finalStep, finalStep] },
    { children: [{ ...finalStep, name: "verify" }] },
    { children: [{ ...finalStep, type: "clone" }] },
    { children: [{ ...finalStep, exit_code: 137 }] },
    { children: [{ ...finalStep, error: "unrelated error" }] },
  ])("does not ignore ambiguous completion failure %j", (change) => {
    const pipeline = {
      ...running,
      status: "failure",
      workflows: [lane, { ...aggregate, ...change }],
    };
    expect(checkoutOomRetry(work, pipeline, LANDED)).toBeNull();
  });

  test.each<[string, Observation]>([
    ["a newer run", { next: { number: 921 } }],
    ["a rerun", { next: { rerun_count: 1 } }],
    ["a different revision", { next: { commit: BASE } }],
    ["a replaced branch", { next: { branch: "main" } }],
    ["a different ref", { next: { ref: "refs/heads/main" } }],
    ["a manual event", { next: { event: "manual" } }],
    ["a passing result", { next: { status: "success" } }],
    [
      "a mixed failure",
      { next: { workflows: [lane, { ...verify, state: "failure" }] } },
    ],
    ["main moving", { head: BASE }],
    ["no cancel adapter", { cancel: "missing" }],
    ["no retry left", { train: { infraRetries: 2 } }],
  ])("keeps CI and the branch while red with %s", async (_label, input) => {
    const result = await observeRun({ pipeline: running, red: true, ...input });
    expect(result.outcome.kind).toBe("pending");
    expect(result.cancelTrainPipeline).not.toHaveBeenCalled();
    expect(result.send).not.toHaveBeenCalled();
  });

  test("a refused cancellation leaves the branch and verdict pending", async () => {
    const result = await observeRun({ pipeline: running, cancel: "rejected" });
    expect(result.outcome.kind).toBe("pending");
    expect(result.cancelTrainPipeline).toHaveBeenCalledOnce();
    expect(result.send).not.toHaveBeenCalled();
  });

  test.each([
    { type: "commands" },
    { name: "verify" },
    { state: "success" },
    { exit_code: 1 },
    { error: undefined },
    { error: "received oom kill" },
    { error: clone.error + " (other)" },
    { uuid: undefined },
    { uuid: uuid.replace("X", "Y") },
    { uuid: "bad", error: "uuid=bad: received oom kill" },
  ])("requires an exact checkout failure, rejecting %j", (change) => {
    const workflow = { ...lane, children: [{ ...clone, ...change }] };
    expect(
      checkoutOomRetry(work, { ...running, workflows: [workflow] }, LANDED),
    ).toBeNull();
  });

  test.each<[string, Partial<WoodpeckerPipeline>, Partial<MergeTrainWork>]>([
    ["recovery", {}, { incidentId: "INC-1" }],
    ["a rerun", { rerun_count: 1 }, {}],
    ["a completed run", { status: "success" }, {}],
    [
      "a passing completion gate",
      { workflows: [lane, { name: "ci-complete", state: "success" }] },
      {},
    ],
    ["an unknown error", { errors: [null] }, {}],
    ["a workflow error", { workflows: [{ ...lane, error: "other" }] }, {}],
    [
      "a sibling diagnostic",
      { workflows: [lane, { ...verify, error: "other" }] },
      {},
    ],
    [
      "another failed step",
      {
        workflows: [
          { ...lane, children: [clone, { ...clone, type: "commands" }] },
        ],
      },
      {},
    ],
    ["unproven cancellation", { workflows: [lane, interrupted] }, {}],
    [
      "an exhausted legacy train",
      { branch: "merge-train/MT-3-a3", ref: "refs/heads/merge-train/MT-3-a3" },
      { attempt: 3, branchName: "merge-train/MT-3-a3" },
    ],
  ])(
    "does not spend an infrastructure retry for %s",
    (_label, pipeline, train) => {
      expect(
        checkoutOomRetry(
          { ...work, ...train },
          { ...running, ...pipeline },
          LANDED,
        ),
      ).toBeNull();
    },
  );
});

describe("cancel only the observed train run", () => {
  const branch = "merge-train/MT-3-a1";
  afterEach(() => vi.unstubAllGlobals());
  test.each([
    { runs: [920], status: 204, sent: 1, accepted: true },
    { runs: [920], status: 409, sent: 1, accepted: false },
    { runs: [920], reruns: 1, status: 204, sent: 0, accepted: false },
    { runs: [921], status: 204, sent: 0, accepted: false },
    { runs: [920, 921], status: 204, sent: 0, accepted: false },
  ])("checks pipeline identity and HTTP status %j", async (scenario) => {
    const { runs: numbers, status, sent, accepted } = scenario;
    const entries = numbers.map((number) => ({
      number,
      rerun_count: "reruns" in scenario ? scenario.reruns : 0,
      event: "push",
      branch,
      ref: `refs/heads/${branch}`,
      commit: TRAIN_SHA,
      status: "running",
    }));
    const requests: string[] = [];
    vi.stubGlobal("fetch", (url: URL | string, init: RequestInit) => {
      if (init.method !== "POST")
        return Promise.resolve(Response.json(entries));
      requests.push(new URL(url).pathname);
      return Promise.resolve(new Response(null, { status }));
    });
    const worker = trainWorkerAdapter(
      work,
      { MERGE_GH_TOKEN: "ghs_fixture", MERGE_WOODPECKER_TOKEN: "fixture" },
      () => Promise.resolve(true),
    );
    const request = worker.cancelTrainPipeline?.(branch, TRAIN_SHA, 920);
    await (accepted
      ? expect(request).resolves.toBeUndefined()
      : expect(request).rejects.toThrow());
    expect(requests).toEqual(
      sent === 1 ? ["/api/repos/1/pipelines/920/cancel"] : [],
    );
  });
});

test("CI keeps running after the train beside it lands", async () => {
  const { value, cancelTrainPipeline } = io("running", "pending");
  expect(await runMergeTrainWork(work, value)).toMatchObject({
    kind: "pending",
  });
  expect(cancelTrainPipeline).not.toHaveBeenCalled();
});

test("a pass on the old main assembles again instead of landing", async () => {
  const { value } = io("success", "success");
  const result = await runMergeTrainWork(work, value);
  expect(result).toMatchObject({
    kind: "stale-base",
    newBaseSha: LANDED,
    reason: expect.stringContaining("passed, but another train landed first"),
  });
  expect(result).not.toHaveProperty("stalePass");
});

test("a negotiated stale pass retains the completed run before reassembly", async () => {
  const { value } = io("success", "success");
  expect(
    await runMergeTrainWork({ ...work, evidenceEnabled: true }, value),
  ).toMatchObject({
    kind: "stale-base",
    newBaseSha: LANDED,
    stalePass: {
      pipelineUrl: PIPELINE_URL,
      ci: {
        startedAt: "1970-01-01T00:01:00.000Z",
        finishedAt: "1970-01-01T00:02:00.000Z",
      },
    },
  });
});

test("a failure on the old main counts at once", async () => {
  const { value } = io("failure", "failure");
  expect(await runMergeTrainWork(work, value)).toMatchObject({
    kind: "ci-failed",
  });
});

test("any other move of main still assembles again right away", async () => {
  const { value, cancelTrainPipeline } = io(
    "running",
    "pending",
    "c".repeat(40),
  );
  expect(await runMergeTrainWork(work, value)).toMatchObject({
    kind: "stale-base",
    newBaseSha: "c".repeat(40),
  });
  expect(cancelTrainPipeline).toHaveBeenCalled();
});
