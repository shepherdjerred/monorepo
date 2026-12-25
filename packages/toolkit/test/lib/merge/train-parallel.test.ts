import type { MergeTrainWork } from "@shepherdjerred/ops-model/merge-train.ts";
import { expect, test, vi } from "vitest";
import type { TrainLandIO } from "#lib/merge/train-land.ts";
import { runMergeTrainWork } from "#lib/merge/train-worker.ts";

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

function io(status: string, ciComplete: string, main = LANDED) {
  const cancelTrainPipeline = vi.fn(() => Promise.resolve());
  const value: TrainLandIO = {
    main: () => Promise.resolve(main),
    mainStatus: () =>
      Promise.resolve({
        headSha: main,
        latest: null,
        lastVerdict: null,
        state: "green",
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
