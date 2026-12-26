import type { MergeTrainWork } from "@shepherdjerred/ops-model/merge-train.ts";
import { describe, expect, test, vi } from "vitest";
import { pullPath } from "#lib/git-spice/merge-stack.ts";
import { extractFailureExcerpt } from "#lib/merge/train-diagnostics.ts";
import type { TrainLandIO } from "#lib/merge/train-land.ts";
import { runMergeTrainWork } from "#lib/merge/train-worker.ts";

const BASE = "a".repeat(40);
const HEAD1 = "1".repeat(40);
const HEAD2 = "2".repeat(40);
const TRAIN_SHA = "8".repeat(40);
const PIPELINE_URL = "https://woodpecker.sjer.red/repos/1/pipeline/910";

function singleBatchVerifyWork(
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
    members: [
      {
        batchId: "MB-6778",
        members: [{ pr: 6778, headSha: HEAD1 }],
        status: "included",
        expectedTreeSha: null,
        githubRequestId: null,
        landedCommits: [],
      },
    ],
    ...overrides,
  };
}

const GREEN_MAIN = {
  headSha: BASE,
  latest: null,
  lastVerdict: null,
  state: "green" as const,
  url: null,
};

function makeVerifyIO(
  filesByPr: Readonly<Record<number, readonly string[]>>,
  overrides: Partial<TrainLandIO> = {},
): {
  io: TrainLandIO;
  deleted: string[];
  cancelTrainPipeline: ReturnType<typeof vi.fn>;
} {
  const deleted: string[] = [];
  const cancelTrainPipeline = vi.fn(() => Promise.resolve());
  const readPrFiles = async (path: string) => {
    const match = /\/pulls\/(\d+)\/files\?per_page=(\d+)&page=(\d+)$/u.exec(
      path,
    );
    if (match === null) throw new Error(`Unexpected read ${path}`);
    const pr = Number(match[1]);
    const perPage = Number(match[2]);
    const page = Number(match[3]);
    const files = filesByPr[pr];
    if (files === undefined)
      throw new Error(`Missing files for PR ${String(pr)}`);
    const start = (page - 1) * perPage;
    return files
      .slice(start, start + perPage)
      .map((filename) => ({ filename }));
  };
  const io: TrainLandIO = {
    main: () => Promise.resolve(BASE),
    mainStatus: () => Promise.resolve(GREEN_MAIN),
    mergeCommit: () => Promise.resolve(null),
    trainPipeline: () => Promise.resolve(null),
    cancelTrainPipeline,
    read: vi.fn(readPrFiles),
    send: vi.fn(async (path: string, init) => {
      if (init.method === "DELETE") {
        deleted.push(path);
        return new Response(null, { status: 204 });
      }
      return Response.json({}, { status: 200 });
    }),
    put: () => Promise.resolve(Response.json({}, { status: 202 })),
    record: () => Promise.resolve(true),
    sleep: () => Promise.resolve(),
    ...overrides,
  };
  return { io, deleted, cancelTrainPipeline };
}

describe("disjoint-lane 1x flake retry", () => {
  test("triggers 1x stale-base flakeRetry on a #6778-like disjoint scout-design-audit failure", async () => {
    const { io, deleted, cancelTrainPipeline } = makeVerifyIO(
      {
        6778: ["packages/homelab/src/cdk8s/src/index.ts", "bun.lock"],
      },
      {
        trainPipeline: vi.fn(async () => ({
          url: PIPELINE_URL,
          pipeline: {
            number: 910,
            commit: TRAIN_SHA,
            status: "failure",
            workflows: [
              { name: "verify", state: "success" },
              { name: "scout-design-audit-app-1", state: "failure" },
              { name: "ci-complete", state: "skipped" },
            ],
          },
        })),
      },
    );

    const outcome = await runMergeTrainWork(singleBatchVerifyWork(), io);
    expect(outcome).toEqual({
      kind: "stale-base",
      newBaseSha: BASE,
      flakeRetry: true,
      reason:
        "Merge Train CI #910 failed only on disjoint lane(s) (scout-design-audit-app-1) untouched by #6778; running 1x automatic flake retry.",
    });
    expect(cancelTrainPipeline).toHaveBeenCalledWith(
      "merge-train/MT-42-a1",
      TRAIN_SHA,
    );
    expect(deleted).toContain(
      "/repos/shepherdjerred/monorepo/git/refs/heads/merge-train/MT-42-a1",
    );
  });

  test("triggers 1x flake retry for docker-e2e on a disjoint PR and refuses when Docker files are touched", async () => {
    const dockerPipeline = {
      url: PIPELINE_URL,
      pipeline: {
        number: 911,
        commit: TRAIN_SHA,
        status: "failure",
        workflows: [
          { name: "verify", state: "success" },
          { name: "docker-e2e", state: "failure" },
        ],
      },
    };
    const disjoint = makeVerifyIO(
      { 6778: ["packages/toolkit/src/lib/merge/train-land.ts"] },
      { trainPipeline: vi.fn(async () => dockerPipeline) },
    );
    expect(
      await runMergeTrainWork(singleBatchVerifyWork(), disjoint.io),
    ).toMatchObject({
      kind: "stale-base",
      flakeRetry: true,
      reason: expect.stringContaining("docker-e2e"),
    });

    const touchingDocker = makeVerifyIO(
      { 6778: ["packages/alert-dashboard/Dockerfile"] },
      { trainPipeline: vi.fn(async () => dockerPipeline) },
    );
    expect(
      await runMergeTrainWork(singleBatchVerifyWork(), touchingDocker.io),
    ).toMatchObject({ kind: "ci-failed" });
  });

  test("refuses 2nd retry when flakeRetries >= 1 or flakeRetryEnabled is false", async () => {
    const pipeline = {
      url: PIPELINE_URL,
      pipeline: {
        number: 912,
        commit: TRAIN_SHA,
        status: "failure",
        workflows: [
          { name: "verify", state: "success" },
          { name: "scout-design-audit-public", state: "failure" },
        ],
      },
    };
    const { io } = makeVerifyIO(
      { 6778: ["packages/toolkit/src/index.ts"] },
      { trainPipeline: vi.fn(async () => pipeline) },
    );

    expect(
      await runMergeTrainWork(singleBatchVerifyWork({ flakeRetries: 1 }), io),
    ).toMatchObject({ kind: "ci-failed" });
    expect(
      await runMergeTrainWork(
        singleBatchVerifyWork({ flakeRetryEnabled: false }),
        io,
      ),
    ).toMatchObject({ kind: "ci-failed" });
  });
});

describe("disjoint-lane 1x flake retry safety guards", () => {
  test("refuses retry when PR touches packages/scout-for-lol/, verify failed, or train has multiple batches", async () => {
    const scoutFailure = {
      url: PIPELINE_URL,
      pipeline: {
        number: 913,
        commit: TRAIN_SHA,
        status: "failure",
        workflows: [
          { name: "verify", state: "success" },
          { name: "scout-design-audit-app-2", state: "failure" },
        ],
      },
    };
    const touchesScout = makeVerifyIO(
      {
        6778: [
          "packages/scout-for-lol/packages/app/src/routes/home.tsx",
          "packages/toolkit/src/index.ts",
        ],
      },
      { trainPipeline: vi.fn(async () => scoutFailure) },
    );
    expect(
      await runMergeTrainWork(singleBatchVerifyWork(), touchesScout.io),
    ).toMatchObject({ kind: "ci-failed" });

    const verifyFailed = makeVerifyIO(
      { 6778: ["packages/homelab/README.md"] },
      {
        trainPipeline: vi.fn(async () => ({
          url: PIPELINE_URL,
          pipeline: {
            number: 914,
            commit: TRAIN_SHA,
            status: "failure",
            workflows: [
              { name: "verify", state: "failure" },
              { name: "scout-design-audit-app-1", state: "failure" },
            ],
          },
        })),
      },
    );
    expect(
      await runMergeTrainWork(singleBatchVerifyWork(), verifyFailed.io),
    ).toMatchObject({ kind: "ci-failed" });

    const multiBatch = singleBatchVerifyWork({
      members: [
        {
          batchId: "MB-1",
          members: [{ pr: 6778, headSha: HEAD1 }],
          status: "included",
          expectedTreeSha: null,
          githubRequestId: null,
          landedCommits: [],
        },
        {
          batchId: "MB-2",
          members: [{ pr: 6779, headSha: HEAD2 }],
          status: "included",
          expectedTreeSha: null,
          githubRequestId: null,
          landedCommits: [],
        },
      ],
    });
    const multi = makeVerifyIO(
      {
        6778: ["packages/homelab/README.md"],
        6779: ["packages/toolkit/README.md"],
      },
      { trainPipeline: vi.fn(async () => scoutFailure) },
    );
    expect(await runMergeTrainWork(multiBatch, multi.io)).toMatchObject({
      kind: "ci-failed",
    });
  });

  test("fails closed when PR files exceed page cap or GitHub API errors, and defers early failure while verify runs", async () => {
    const scoutFailure = {
      url: PIPELINE_URL,
      pipeline: {
        number: 915,
        commit: TRAIN_SHA,
        status: "failure",
        workflows: [
          { name: "verify", state: "success" },
          { name: "scout-design-audit-docs", state: "failure" },
        ],
      },
    };
    const hugePrFiles = Array.from(
      { length: 300 },
      (_, idx) => `packages/homelab/file-${String(idx)}.ts`,
    );
    const capped = makeVerifyIO(
      { 6778: hugePrFiles },
      { trainPipeline: vi.fn(async () => scoutFailure) },
    );
    expect(
      await runMergeTrainWork(singleBatchVerifyWork(), capped.io),
    ).toMatchObject({ kind: "ci-failed" });

    const readError = makeVerifyIO(
      {},
      {
        trainPipeline: vi.fn(async () => scoutFailure),
        read: vi.fn(() =>
          Promise.reject(new Error(`500 on ${pullPath(6778)}`)),
        ),
      },
    );
    expect(
      await runMergeTrainWork(singleBatchVerifyWork(), readError.io),
    ).toMatchObject({ kind: "ci-failed" });

    const verifyStillRunning = makeVerifyIO(
      { 6778: ["packages/homelab/README.md"] },
      {
        trainPipeline: vi.fn(async () => ({
          url: PIPELINE_URL,
          pipeline: {
            number: 916,
            commit: TRAIN_SHA,
            status: "running",
            workflows: [
              { name: "verify", state: "running" },
              { name: "scout-design-audit-app-1", state: "failure" },
            ],
          },
        })),
      },
    );
    expect(
      await runMergeTrainWork(singleBatchVerifyWork(), verifyStillRunning.io),
    ).toMatchObject({
      kind: "pending",
      reason: expect.stringContaining("Waiting for verify to settle"),
    });
  });
});

describe("structured failure excerpts and configError tagging", () => {
  test("extracts Turbo task and Playwright test failure lines, strips ANSI, redacts secrets, and bounds length", () => {
    const esc = String.fromCodePoint(0x1b);
    const turboLogs = [
      `${esc}[31m@shepherdjerred/merge:test:ci: FAIL src/metrics.test.ts > renders gauges${esc}[0m`,
      " Tasks:    12 successful, 13 total",
      "Failed:    @shepherdjerred/merge#test:ci",
      " ERROR  run failed: command exited (1)",
    ].join("\n");
    const turboExcerpt = extractFailureExcerpt(turboLogs);
    expect(turboExcerpt).toContain("Failed: @shepherdjerred/merge#test:ci");
    expect(turboExcerpt).not.toContain(`${esc}[`);

    const playwrightLogs = [
      "Running 12 tests using 1 worker",
      "  1) [chromium-desktop] › design-audit.spec.ts:88:5 › home page screenshot matches golden",
      "    Error: expect(page).toHaveScreenshot() failed",
      "    Screenshot comparison failed: 412 pixels (ratio 0.02) are different with token SUPER_SECRET_TOKEN_VALUE",
    ].join("\n");
    const pwExcerpt = extractFailureExcerpt(playwrightLogs, {
      secrets: ["SUPER_SECRET_TOKEN_VALUE"],
    });
    expect(pwExcerpt).toContain(
      "1) [chromium-desktop] › design-audit.spec.ts:88:5",
    );
    expect(pwExcerpt).not.toContain("SUPER_SECRET_TOKEN_VALUE");
    expect(pwExcerpt?.length ?? 0).toBeLessThanOrEqual(400);

    const longLine = `FAIL packages/example/test.ts ${"x".repeat(600)}`;
    const bounded = extractFailureExcerpt(longLine);
    expect(bounded?.length).toBe(400);
    expect(bounded?.endsWith("...")).toBe(true);
  });

  test("attaches failingStepSummary to single-batch ci-failed reason and degrades gracefully on errors", async () => {
    const failedVerify = {
      url: PIPELINE_URL,
      pipeline: {
        number: 920,
        commit: TRAIN_SHA,
        status: "failure",
        workflows: [{ name: "verify", state: "failure" }],
      },
    };
    const withSummary = makeVerifyIO(
      { 6778: ["packages/merge/src/metrics.ts"] },
      {
        trainPipeline: vi.fn(async () => failedVerify),
        failingStepSummary: vi.fn(
          async () =>
            "Failed: @shepherdjerred/merge#test:ci | FAIL src/metrics.test.ts",
        ),
      },
    );
    expect(
      await runMergeTrainWork(singleBatchVerifyWork(), withSummary.io),
    ).toMatchObject({
      kind: "ci-failed",
      reason:
        "Merge Train CI #920 failed (verify): Failed: @shepherdjerred/merge#test:ci | FAIL src/metrics.test.ts",
    });

    const failingSummary = makeVerifyIO(
      { 6778: ["packages/merge/src/metrics.ts"] },
      {
        trainPipeline: vi.fn(async () => failedVerify),
        failingStepSummary: vi.fn(() => Promise.reject(new Error("timeout"))),
      },
    );
    expect(
      await runMergeTrainWork(singleBatchVerifyWork(), failingSummary.io),
    ).toMatchObject({
      kind: "ci-failed",
      reason: "Merge Train CI #920 failed (verify)",
    });
  });

  test("tags workflow-less status error outcomes with configError: true", async () => {
    const configErrorPipeline = {
      url: PIPELINE_URL,
      pipeline: {
        number: 921,
        commit: TRAIN_SHA,
        status: "error",
        workflows: [],
      },
    };
    const { io } = makeVerifyIO(
      {},
      { trainPipeline: vi.fn(async () => configErrorPipeline) },
    );
    expect(
      await runMergeTrainWork(singleBatchVerifyWork({ attempt: 1 }), io),
    ).toMatchObject({
      kind: "stale-base",
      configError: true,
    });
    expect(
      await runMergeTrainWork(singleBatchVerifyWork({ attempt: 3 }), io),
    ).toMatchObject({
      kind: "ci-failed",
      configError: true,
    });
  });
});
