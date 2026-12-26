import {
  formatTrainGatesVerdict,
  MergeTrainOutcomeSchema,
  type MergeTrainWork,
} from "@shepherdjerred/ops-model/merge-train.ts";
import { describe, expect, test, vi } from "vitest";
import type { TrainLandIO } from "#lib/merge/train-land.ts";
import { runMergeTrainWork } from "#lib/merge/train-worker.ts";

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
  readonly gates?: string;
  readonly culprits?: readonly number[];
  readonly trainSha?: string;
  readonly main?: "green" | "red";
};

function io({
  status,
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
          workflows: [
            { name: "verify", state: "failure" },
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
    const { value } = io({ status: "killed" });
    const outcome = await runMergeTrainWork(work([[1], [2]], overrides), {
      ...value,
      trainPipeline: () =>
        Promise.resolve({
          url: URL,
          pipeline: {
            number: 910,
            commit: TRAIN_SHA,
            status: "killed",
            workflows: [],
          },
        }),
    });
    expect(outcome).toMatchObject(expected);
  },
);
