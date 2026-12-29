import type { MergeTrainWork } from "@shepherdjerred/ops-model/merge-train.ts";
import { describe, expect, test, vi } from "vitest";
import type { MainStatus } from "#lib/ci/main.ts";
import type { WoodpeckerPipeline } from "#lib/woodpecker/ci.ts";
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

const failedCommand = (name: string) => ({
  id: 1,
  pid: 1,
  name,
  type: "commands",
  state: "failure",
  exit_code: 1,
});
const redTrain: WoodpeckerPipeline = {
  number: 910,
  event: "push",
  branch: "merge-train/MT-42-a1",
  ref: "refs/heads/merge-train/MT-42-a1",
  commit: TRAIN_SHA,
  status: "failure",
  errors: [{ is_warning: true }],
  workflows: [
    {
      name: "verify",
      state: "failure",
      finished: 30,
      children: [failedCommand("verify")],
    },
    {
      name: "ci-complete",
      state: "failure",
      started: 30,
      children: [failedCommand("ci-complete")],
    },
    { name: "train-gates", state: "success" },
  ],
};

const publishing: WoodpeckerPipeline = {
  number: 909,
  event: "push",
  branch: "main",
  commit: BASE,
  status: "running",
  workflows: [
    { name: "verify", state: "success" },
    { name: "playwright-e2e", state: "success" },
    { name: "images", state: "running" },
  ],
};

function failedMain(name: string): WoodpeckerPipeline {
  return {
    ...publishing,
    number: 907,
    commit: "b".repeat(40),
    status: "failure",
    workflows: publishing.workflows.map((w) => ({
      ...w,
      state: w.name === name ? "failure" : "success",
    })),
  };
}

const recovery: MainStatus = {
  headSha: BASE,
  latest: publishing,
  lastVerdict: failedMain("images"),
  state: "red",
  url: null,
};

function recovering(main: MainStatus, pipeline = redTrain) {
  return io("failure", LINT_LOG, {
    mainStatus: () => Promise.resolve(main),
    trainPipeline: () => Promise.resolve({ url: URL, pipeline }),
  });
}

test("diagnoses a failed verification before publication recovers, without letting it land", async () => {
  const worker = recovering(recovery);
  for (const prs of [[1], [1, 2, 3]]) {
    expect(await runMergeTrainWork(work(prs), worker)).toMatchObject({
      kind: "ci-failed",
    });
  }
  expect(
    await runMergeTrainWork(work([1], { kind: "land" }), worker),
  ).toMatchObject({
    kind: "pending",
    reason: expect.stringContaining("Main is red"),
  });
});

test("also isolates a failed train if the exact main push failed only in publication", async () => {
  const latest = { ...failedMain("images"), commit: BASE };
  const result = await runMergeTrainWork(
    work([1, 2, 3], { splitHintsEnabled: true }),
    recovering({ ...recovery, latest, lastVerdict: latest }),
  );
  expect(result).toMatchObject({ kind: "ci-failed", isolateBatchId: "MB-1" });
});

test("keeps holding on absent, stale, or mixed evidence without reading logs", async () => {
  const verify = { name: "verify", state: "success" };
  const browser = { name: "playwright-e2e", state: "pending" };
  const log = vi.fn(() => Promise.resolve(null));
  const check = async (
    main: Partial<MainStatus>,
    train: Partial<WoodpeckerPipeline> = {},
  ) => {
    const result = await runMergeTrainWork(work([1, 2]), {
      ...recovering({ ...recovery, ...main }, { ...redTrain, ...train }),
      failedStepLogs: log,
    });
    expect(result).toMatchObject({ kind: "pending" });
  };
  await check({ latest: null });
  await check({ lastVerdict: null });
  await check({ headSha: "f".repeat(40) });
  await check({ lastVerdict: failedMain("verify") });
  await check({ lastVerdict: failedMain("playwright-e2e") });
  await check({ lastVerdict: { ...failedMain("images"), number: 912 } });
  for (const latest of [
    { ...publishing, commit: "f".repeat(40) },
    { ...publishing, event: "manual" },
    { ...publishing, errors: [{ is_warning: false }] },
    { ...publishing, rerun_count: 1 },
    { ...publishing, workflows: [verify] },
    { ...publishing, status: "failure" },
    ...["killed", "skipped", "unknown"].map((state) => ({
      ...publishing,
      workflows: [verify, { name: "images", state }],
    })),
    { ...publishing, workflows: [browser] },
    { ...publishing, workflows: [verify, verify] },
    { ...publishing, workflows: [verify, browser] },
    {
      ...publishing,
      workflows: [verify, { name: "new-check", state: "failure" }],
    },
    { ...publishing, workflows: [{ name: "verify", state: "failure" }] },
  ])
    await check({ latest });
  await check({}, { status: "running" });
  await check({}, { event: "manual" });
  await check({}, { commit: BASE });
  await check({}, { ref: "refs/heads/main" });
  await check({}, { workflows: [] });
  await check({}, { rerun_count: 1 });
  await check({}, { errors: [{ is_warning: false }] });
  await check(
    {},
    { workflows: redTrain.workflows.filter((w) => w.name !== "train-gates") },
  );
  await check(
    {},
    {
      workflows: redTrain.workflows.map((w) =>
        w.name === "ci-complete" ? { ...w, started: 20 } : w,
      ),
    },
  );
  for (const child of [
    failedCommand("clone"),
    { ...failedCommand("verify"), exit_code: 137 },
  ]) {
    await check(
      {},
      {
        workflows: redTrain.workflows.map((w) =>
          w.name === "verify" ? { ...w, children: [child] } : w,
        ),
      },
    );
  }
  await check({}, { workflows: [...redTrain.workflows, browser] });
  await check(
    {},
    { workflows: [...redTrain.workflows, { name: "test", state: "failure" }] },
  );
  expect(log).not.toHaveBeenCalled();
});
