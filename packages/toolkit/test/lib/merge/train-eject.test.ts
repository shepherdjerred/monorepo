import {
  formatTrainGatesVerdict,
  MergeTrainOutcomeSchema,
  type MergeTrainWork,
} from "@shepherdjerred/ops-model/merge-train.ts";
import { describe, expect, test, vi } from "vitest";
import type { TrainLandIO } from "#lib/merge/train-land.ts";
import { runMergeTrainWork } from "#lib/merge/train-worker.ts";
import type { WoodpeckerPipeline } from "#lib/woodpecker/ci.ts";

const BASE = "a".repeat(40);
const TRAIN_SHA = "8".repeat(40);
const URL = "https://woodpecker.sjer.red/repos/1/pipeline/910";
const culprit = (pr: number) => ({
  pr,
  gate: "check-system-budgets",
  error: "packages/toolkit (frozen): modules is 508, ceiling 506",
  fix: "reduce the package",
});

/** One batch per entry; a batch may hold several pull requests. */
function work(
  batches: readonly (readonly number[])[],
  overrides: Partial<MergeTrainWork> = {},
): MergeTrainWork {
  return {
    id: "MT-42",
    attempt: 1,
    revision: 3,
    flakeRetries: 0,
    flakeRetryEnabled: true,
    ejectEnabled: true,
    kind: "verify",
    baseSha: BASE,
    branchName: "merge-train/MT-42-a1",
    trainSha: TRAIN_SHA,
    members: batches.map((prs) => ({
      batchId: `MB-${String(prs[0])}`,
      members: prs.map((pr) => ({ pr, headSha: "1".repeat(40) })),
      status: "included",
      expectedTreeSha: null,
      githubRequestId: null,
      landedCommits: [],
    })),
    ...overrides,
  };
}

type Pipeline = {
  readonly status: string;
  readonly workflows?: WoodpeckerPipeline["workflows"];
  readonly errors?: WoodpeckerPipeline["errors"];
  readonly gates?: string;
  readonly culprits?: readonly number[];
  readonly trainSha?: string;
  readonly main?: "green" | "red";
};

function io({
  status,
  workflows: checks = [{ name: "verify", state: "failure" }],
  errors,
  gates,
  culprits = [],
  trainSha = TRAIN_SHA,
  main = "green",
}: Pipeline) {
  const cancelTrainPipeline = vi.fn(() => Promise.resolve());
  const value: TrainLandIO = {
    main: () => Promise.resolve(BASE),
    mainStatus: () =>
      Promise.resolve({
        headSha: BASE,
        latest: null,
        lastVerdict: null,
        state: main,
        url: null,
      }),
    mergeCommit: () => Promise.resolve(null),
    trainPipeline: () =>
      Promise.resolve({
        url: URL,
        pipeline: {
          number: 910,
          commit: TRAIN_SHA,
          status,
          errors,
          workflows: [
            ...checks,
            ...(gates === undefined
              ? []
              : [{ name: "train-gates", state: gates }]),
          ],
        },
      }),
    cancelTrainPipeline,
    record: () => Promise.resolve(true),
    failedStepLogs: ({ workflows }) =>
      Promise.resolve(
        workflows.map(({ name }) => ({
          name,
          exitCode: 1,
          log:
            name === "train-gates"
              ? `searching\n${formatTrainGatesVerdict({ version: 1, trainSha, culprits: culprits.map((pr) => culprit(pr)) })}`
              : " Failed:    @scope/media#lint",
        })),
      ),
    read: () => Promise.resolve([]),
    send: () => Promise.resolve(new Response(null, { status: 204 })),
    put: () => Promise.resolve(Response.json({}, { status: 202 })),
  };
  return { value, cancelTrainPipeline };
}

describe.each(["running", "failure"])(
  "a train whose pipeline is %s",
  (status) => {
    test("loses only the batch that holds the named PR", async () => {
      const { value, cancelTrainPipeline } = io({
        status,
        gates: "failure",
        culprits: [2],
      });
      const outcome = await runMergeTrainWork(work([[1], [4, 2], [3]]), value);
      expect(MergeTrainOutcomeSchema.parse(outcome)).toMatchObject({
        kind: "eject",
        newBaseSha: BASE,
        evicted: [
          {
            batchId: "MB-4",
            pr: 2,
            reason: expect.stringContaining("modules is 508, ceiling 506"),
          },
        ],
        reason: expect.stringContaining("Re-assembling the other 2 batch(es)"),
      });
      expect(cancelTrainPipeline).toHaveBeenCalledOnce();
    });

    test("ejects while main is red, because main was judged without the PR", async () => {
      const { value } = io({
        status,
        gates: "failure",
        culprits: [2],
        main: "red",
      });
      expect(await runMergeTrainWork(work([[1], [2]]), value)).toMatchObject({
        kind: "eject",
      });
    });

    test.each<[string, Partial<Pipeline>, Partial<MergeTrainWork>]>([
      ["ejecting is off", { culprits: [2] }, { ejectEnabled: undefined }],
      ["no member is to blame", { culprits: [] }, {}],
      [
        "the verdict is for another train",
        { culprits: [2], trainSha: BASE },
        {},
      ],
      ["it names a PR that is not aboard", { culprits: [2, 99] }, {}],
      ["the gates passed", { gates: "success", culprits: [2] }, {}],
    ])("splits as before when %s", async (_name, pipeline, overrides) => {
      const { value } = io({ status, gates: "failure", ...pipeline });
      expect(
        await runMergeTrainWork(work([[1], [2]], overrides), value),
      ).toMatchObject({ kind: "ci-failed" });
    });
  },
);

test("waits for train-gates before splitting, but not for a lone batch", async () => {
  const waiting = io({ status: "running", gates: "running" });
  expect(
    await runMergeTrainWork(work([[1], [2]]), waiting.value),
  ).toMatchObject({
    kind: "pending",
    reason: expect.stringContaining("train-gates"),
  });
  expect(waiting.cancelTrainPipeline).not.toHaveBeenCalled();
  expect(await runMergeTrainWork(work([[1]]), waiting.value)).toMatchObject({
    kind: "ci-failed",
  });
});

test.each<[string, Partial<MergeTrainWork>, object]>([
  [
    "many ejections, no retry yet",
    { attempt: 9 },
    { kind: "stale-base", infraRetry: true },
  ],
  [
    "the last retry",
    { infraRetries: 1 },
    { kind: "stale-base", infraRetry: true },
  ],
  ["retries used up", { infraRetries: 2 }, { kind: "ci-failed" }],
])(
  "counts infrastructure retries apart from ejections: %s",
  async (_name, overrides, expected) => {
    const { value } = io({ status: "killed", workflows: [] });
    const outcome = await runMergeTrainWork(work([[1], [2]], overrides), value);
    expect(outcome).toMatchObject(expected);
  },
);

function workspaceFixtures() {
  const step = {
    id: 1,
    pid: 1,
    name: "verify",
    state: "success",
    exit_code: 0,
  };
  const collision = {
    name: "verify",
    state: "failure",
    error:
      'persistentvolumeclaims "wp-01may36w4ggzfg0f8cezwwxn2f-0-default" already exists',
    children: [step],
  };
  const apps = "playwright-apps-e2e";
  const canceled = {
    name: "playwright-e2e",
    state: "failure",
    error: "context canceled",
  };
  const auditName = "scout-design-audit-app-1";
  const stopped = {
    ...step,
    name: auditName,
    state: "killed",
    error: "Canceled",
  };
  const interrupted = { name: auditName, state: "killed", children: [stopped] };
  return { step, collision, apps, canceled, stopped, interrupted };
}

describe("default workspace collision", () => {
  const { step, collision, apps, canceled, stopped, interrupted } =
    workspaceFixtures();

  test.each<Pipeline>([
    {
      status: "running",
      workflows: [
        { ...collision, name: apps, children: [{ ...step, name: apps }] },
        { name: "verify", state: "running" },
      ],
    },
    {
      status: "killed",
      workflows: [collision, canceled, { ...collision, name: apps }],
      errors: [{ is_warning: true, message: "lint warning" }],
    },
    {
      status: "killed",
      workflows: [collision, interrupted],
    },
    {
      status: "failure",
      workflows: [{ ...collision, children: [{ ...step, state: "killed" }] }],
    },
  ])(
    "reassembles a $status train on the new main within the infrastructure budget",
    async (pipeline) => {
      const { value, cancelTrainPipeline } = io(pipeline);
      const tip = "b".repeat(40);
      const train = work([[1], [2]], {
        siblingLandedTip: tip,
        attempt: 8,
        infraRetries: 1,
      });
      expect(
        await runMergeTrainWork(train, {
          ...value,
          main: () => Promise.resolve(tip),
        }),
      ).toEqual({
        kind: "stale-base",
        newBaseSha: tip,
        infraRetry: true,
        reason: expect.stringMatching(/workspace/i),
      });
      expect(cancelTrainPipeline).toHaveBeenCalledWith(
        train.branchName,
        TRAIN_SHA,
      );
    },
  );

  test.each<[string, string]>([
    ["running", "pending"],
    ["success", "stale-base"],
    ["failure", "ci-failed"],
  ])(
    "keeps a %s verification result when a Scout claim collides",
    async (state, kind) => {
      const audit = { ...collision, name: "scout-design-audit-public" };
      const { value, cancelTrainPipeline } = io({
        status: "running",
        workflows: [audit, { name: "verify", state }],
      });
      expect(await runMergeTrainWork(work([[1]]), value)).toMatchObject({
        kind,
      });
      expect(cancelTrainPipeline).toHaveBeenCalledTimes(
        state === "running" ? 0 : 1,
      );
    },
  );

  test.each<[string, Partial<Pipeline>, string]>([
    ["main is red", { main: "red" }, "pending"],
    ["gates are running", { gates: "running" }, "pending"],
    ["gates found a culprit", { gates: "failure", culprits: [2] }, "eject"],
  ])(
    "preserves the existing verdict when %s",
    async (_label, overrides, kind) => {
      const { value, cancelTrainPipeline } = io({
        status: "running",
        workflows: [collision],
        ...overrides,
      });
      expect(await runMergeTrainWork(work([[1], [2]]), value)).toMatchObject({
        kind,
      });
      expect(cancelTrainPipeline).toHaveBeenCalledTimes(
        kind === "pending" ? 0 : 1,
      );
    },
  );

  test.each([
    { status: "running", workflow: interrupted },
    { status: "killed", workflow: { ...interrupted, state: "success" } },
    ...[
      { state: "success" },
      { exit_code: 1 },
      { error: "Canceled during a build error" },
    ].map((change) => ({
      status: "killed",
      workflow: { ...interrupted, children: [{ ...stopped, ...change }] },
    })),
  ])(
    "rejects ambiguous cancellation evidence %j",
    async ({ status, workflow }) => {
      const { value } = io({ status, workflows: [collision, workflow] });
      expect(await runMergeTrainWork(work([[1], [2]]), value)).toMatchObject({
        kind: "ci-failed",
      });
    },
  );

  test.each<[string, Partial<Pipeline>, Partial<MergeTrainWork>]>([
    ["infrastructure retries exhausted", {}, { infraRetries: 2 }],
    ["legacy attempts exhausted", {}, { ejectEnabled: undefined, attempt: 3 }],
    ["a pipeline error", { errors: [{ message: "invalid config" }] }, {}],
    ["an unknown diagnostic", { errors: [null] }, {}],
    [
      "a diagnostic on an interrupted sibling",
      {
        workflows: [
          collision,
          { ...canceled, state: "killed", error: "out of memory" },
        ],
      },
      {},
    ],
    ["context cancellation alone", { workflows: [canceled] }, {}],
    [
      "another claim",
      {
        workflows: [
          {
            ...collision,
            error: collision.error.replace("-default", "-cache"),
          },
        ],
      },
      {},
    ],
    [
      "an unrelated failure past the display limit",
      {
        workflows: [
          ...Array.from({ length: 5 }, (_, i) => ({
            ...collision,
            name: String(i),
          })),
          { name: "lint", state: "failure" },
        ],
      },
      {},
    ],
  ])("does not retry with %s", async (_label, pipeline, overrides) => {
    const { value } = io({
      status: "killed",
      workflows: [collision],
      ...pipeline,
    });
    expect(
      await runMergeTrainWork(work([[1], [2]], overrides), value),
    ).toMatchObject({ kind: "ci-failed" });
  });

  test.each([
    { state: "failure" },
    { state: "error" },
    { exit_code: 1 },
    { error: "unexpected build error" },
  ])("does not hide step evidence %j", async (failure) => {
    const { value } = io({
      status: "running",
      workflows: [{ ...collision, children: [{ ...step, ...failure }] }],
    });
    expect(await runMergeTrainWork(work([[1], [2]]), value)).toMatchObject({
      kind: "ci-failed",
    });
  });
});
