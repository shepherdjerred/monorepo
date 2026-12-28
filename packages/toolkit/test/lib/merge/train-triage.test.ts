import type { MergeTrainWork } from "@shepherdjerred/ops-model/merge-train.ts";
import { describe, expect, test, vi } from "vitest";
import type { TrainLandIO } from "#lib/merge/train-land.ts";
import { fetchFailedStepLogs } from "#lib/merge/train-diagnostics.ts";
import { runMergeTrainWork } from "#lib/merge/train-worker.ts";

const BASE = "a".repeat(40);
const TRAIN_SHA = "8".repeat(40);
const URL = "https://woodpecker.sjer.red/repos/1/pipeline/910";

function work(
  prs: readonly number[],
  overrides: Partial<MergeTrainWork> = {},
): MergeTrainWork {
  return {
    id: "MT-42",
    attempt: 1,
    revision: 3,
    flakeRetries: 0,
    flakeRetryEnabled: true,
    kind: "verify",
    baseSha: BASE,
    branchName: "merge-train/MT-42-a1",
    trainSha: TRAIN_SHA,
    members: prs.map((pr) => ({
      batchId: `MB-${String(pr)}`,
      members: [{ pr, headSha: "1".repeat(40) }],
      status: "included",
      expectedTreeSha: null,
      githubRequestId: null,
      landedCommits: [],
    })),
    ...overrides,
  };
}

const TIMEOUT_LOG = [
  "@homelab/cdktn:test:ci:  FAIL  src/seaweedfs.test.ts > seaweedfs",
  "@homelab/cdktn:test:ci: HookTimeoutError: Hook timed out in 10000ms.",
  "@homelab/cdktn#test:ci:  ERROR  command (/woodpecker/src/github.com/shepherdjerred/monorepo/packages/cdktn) bun exited (1)",
  " Failed:    @homelab/cdktn#test:ci",
].join("\n");

const LINT_LOG = [
  "@scope/media:lint:   error layer-coverage: src/new.ts belongs to no declared layer",
  "@scope/media#lint:  ERROR  command (/woodpecker/src/github.com/shepherdjerred/monorepo/packages/media) bun exited (1)",
  " Failed:    @scope/media#lint",
].join("\n");

function io(
  pipelineStatus: "running" | "failure",
  log: string | null,
  overrides: Partial<TrainLandIO> = {},
): TrainLandIO {
  return {
    main: () => Promise.resolve(BASE),
    mainStatus: () =>
      Promise.resolve({
        headSha: BASE,
        latest: null,
        lastVerdict: null,
        state: "green",
        url: null,
      }),
    mergeCommit: () => Promise.resolve(null),
    trainPipeline: () =>
      Promise.resolve({
        url: URL,
        pipeline: {
          number: 910,
          commit: TRAIN_SHA,
          status: pipelineStatus,
          workflows: [{ name: "verify", state: "failure" }],
        },
      }),
    failedStepLogs: () =>
      Promise.resolve(
        log === null ? null : [{ name: "verify", exitCode: 1, log }],
      ),
    read: (path) =>
      Promise.resolve([
        {
          filename: path.includes("/pulls/1/")
            ? "packages/media/src/new.ts"
            : "README.md",
        },
      ]),
    send: () => Promise.resolve(new Response(null, { status: 204 })),
    put: () => Promise.resolve(Response.json({}, { status: 202 })),
    record: () => Promise.resolve(true),
    ...overrides,
  };
}

describe.each(["running", "failure"] as const)(
  "a train whose pipeline is %s with a failed step",
  (status) => {
    test.each([[[1]], [[1, 2]]])("retries a timeout once: %j", async (prs) => {
      const cancelTrainPipeline = vi.fn(() => Promise.resolve());
      expect(
        await runMergeTrainWork(
          work(prs),
          io(status, TIMEOUT_LOG, { cancelTrainPipeline }),
        ),
      ).toMatchObject({
        kind: "stale-base",
        newBaseSha: BASE,
        flakeRetry: true,
      });
      expect(cancelTrainPipeline).toHaveBeenCalledOnce();
    });

    test.each([
      ["the retry is used up", { flakeRetries: 1 }, TIMEOUT_LOG],
      ["the flag is off", { flakeRetryEnabled: false }, TIMEOUT_LOG],
      ["the logs cannot be read", {}, null],
    ])("fails as before when %s", async (_name, overrides, log) => {
      const outcome = await runMergeTrainWork(
        work([1, 2], overrides),
        io(status, log),
      );
      expect(outcome).toMatchObject({ kind: "ci-failed" });
      expect(JSON.stringify(outcome)).not.toContain("culprit");
    });

    test("only suggests isolation to a compatible Hub on a multi-batch failure", async () => {
      const enabled = { splitHintsEnabled: true } as const;
      const outcome = await runMergeTrainWork(
        work([1, 2, 3], enabled),
        io(status, LINT_LOG),
      );
      expect(outcome).toMatchObject({
        kind: "ci-failed",
        isolateBatchId: "MB-1",
      });
      for (const request of [
        work([1, 2, 3]),
        work([1, 2], enabled),
        work([1, 2, 3], { ...enabled, incidentId: "INC-216" }),
      ]) {
        expect(
          await runMergeTrainWork(request, io(status, LINT_LOG)),
        ).not.toHaveProperty("isolateBatchId");
      }
    });

    test("an install failure before train-gates suggests a split without eviction", async () => {
      const log = [
        "error: lockfile had changes, but lockfile is frozen",
        'CI_INSTALL_DIAGNOSTIC {"schemaVersion":1,"elapsedSeconds":1,"exitCode":1}',
      ].join("\n");
      const outcome = await runMergeTrainWork(
        work([1, 2, 3], { ejectEnabled: true, splitHintsEnabled: true }),
        io(status, null, {
          trainPipeline: () =>
            Promise.resolve({
              url: URL,
              pipeline: {
                number: 910,
                commit: TRAIN_SHA,
                status,
                workflows: [{ name: "train-gates", state: "failure" }],
              },
            }),
          failedStepLogs: () =>
            Promise.resolve([{ name: "train-gates", exitCode: 1, log }]),
          read: (path) =>
            Promise.resolve([
              {
                filename: path.includes("/pulls/2/") ? "bun.lock" : "README.md",
              },
            ]),
        }),
      );
      expect(outcome).toMatchObject({
        kind: "ci-failed",
        isolateBatchId: "MB-2",
        reason: expect.stringContaining("Split suggestion: frozen install"),
      });
    });

    test("names the likely culprit without evicting it", async () => {
      expect(
        await runMergeTrainWork(work([1, 2]), io(status, LINT_LOG)),
      ).toMatchObject({
        kind: "ci-failed",
        reason: expect.stringContaining(
          ". Likely culprit: #1 (@scope/media#lint: packages/media/src/new.ts)",
        ),
      });
    });
  },
);

test("holds for a red main before reading any log", async () => {
  const failedStepLogs = vi.fn(() => Promise.resolve(null));
  const outcome = await runMergeTrainWork(
    work([1]),
    io("running", TIMEOUT_LOG, {
      failedStepLogs,
      mainStatus: () =>
        Promise.resolve({
          headSha: BASE,
          latest: null,
          lastVerdict: null,
          state: "red",
          url: null,
        }),
    }),
  );
  expect(outcome).toMatchObject({ kind: "pending" });
  expect(failedStepLogs).not.toHaveBeenCalled();
});

test("reads no logs when a failed workflow has no failed step", async () => {
  expect(
    await fetchFailedStepLogs(
      {
        number: 1,
        commit: TRAIN_SHA,
        status: "failure",
        workflows: [{ name: "verify", state: "failure" }],
      },
      { token: "t", baseUrl: URL, repoId: 1 },
    ),
  ).toBeNull();
});
