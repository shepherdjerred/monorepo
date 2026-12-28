import type { MergeTrainWork } from "@shepherdjerred/ops-model/merge-train.ts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { TrainLandIO } from "#lib/merge/train-land.ts";
import {
  runMergeTrainWork,
  trainWorkerAdapter,
} from "#lib/merge/train-worker.ts";
import type { WoodpeckerPipeline } from "#lib/woodpecker/ci.ts";

const BASE = "a".repeat(40);
const LANDED = "b".repeat(40);
const TRAIN_SHA = "8".repeat(40);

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
        url: "https://woodpecker.sjer.red/repos/1/pipeline/920",
        pipeline: {
          number: 920,
          commit: TRAIN_SHA,
          status,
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

  async function observe(input: Observation) {
    const train: MergeTrainWork = {
      ...work,
      ejectEnabled: true,
      ...input.train,
    };
    const { value, cancelTrainPipeline } = io("running", "pending", LANDED, {
      ...input,
      pipeline: {
        created: now - 270,
        workflows: [verify, complete, gates],
        errors: [{ message: "lint", is_warning: true }],
        ...input.pipeline,
      },
    });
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

describe("cancel only the observed train run", () => {
  const branch = "merge-train/MT-3-a1";
  afterEach(() => vi.unstubAllGlobals());
  test.each([
    { runs: [920], status: 204, sent: 1, accepted: true },
    { runs: [920], status: 409, sent: 1, accepted: false },
    { runs: [921], status: 204, sent: 0, accepted: false },
    { runs: [920, 921], status: 204, sent: 0, accepted: false },
  ])(
    "checks pipeline identity and HTTP status %j",
    async ({ runs: numbers, status, sent, accepted }) => {
      const entries = numbers.map((number) => ({
        number,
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
    },
  );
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
  expect(await runMergeTrainWork(work, value)).toMatchObject({
    kind: "stale-base",
    newBaseSha: LANDED,
    reason: expect.stringContaining("passed, but another train landed first"),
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
