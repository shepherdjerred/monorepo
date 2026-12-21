import { fixtureMergeRelease } from "@shepherdjerred/ops-model/merge-release.testing.ts";
import type { MergeTrainWork } from "@shepherdjerred/ops-model/merge-train.ts";
import { expect, test, vi } from "vitest";
import {
  claimAndRunMergeTrainImpl,
  recordMergeTrainResultImpl,
} from "./merge-train.ts";

const signal = new AbortController().signal;
const env = {
  OPS_HUB_URL: "https://hub.invalid",
  MERGE_WORKER_TOKEN: "fixture-worker",
  MERGE_WOODPECKER_TOKEN: "fixture-woodpecker",
  MERGE_GITHUB_APP_ID: "42",
  MERGE_GITHUB_APP_INSTALLATION_ID: "99",
  MERGE_GITHUB_APP_PRIVATE_KEY: "fixture-key",
};
const requestId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const resultId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const release = fixtureMergeRelease("active");
const baseSha = "a".repeat(40);
const headSha = "1".repeat(40);
const landedSha = "2".repeat(40);

function trainWork(
  kind: MergeTrainWork["kind"],
  overrides: Partial<MergeTrainWork> = {},
): MergeTrainWork {
  return {
    id: "MT-1",
    attempt: 1,
    revision: 2,
    kind,
    baseSha,
    branchName: "merge-train/MT-1-a1",
    trainSha: "c".repeat(40),
    members: [
      {
        batchId: "MB-1",
        members: [{ pr: 101, headSha }],
        status: "included",
        expectedTreeSha: "d".repeat(40),
        githubRequestId: null,
        landedCommits: [],
      },
    ],
    ...overrides,
  };
}

test("gracefully returns null when Hub /train/claim returns 404 during rolling upgrade", async () => {
  const request = vi.fn(async () => new Response("Not Found", { status: 404 }));
  const result = await claimAndRunMergeTrainImpl(requestId, resultId, {
    env,
    signal,
    release,
    request,
  });
  expect(result).toBeNull();
});

function makeActivityMocks() {
  return {
    mint: vi.fn(async () => ({
      token: "ghs_fixture",
      expiresAt: new Date(Date.now() + 60_000),
    })),
    resolveSlug: vi.fn(async () => "fixture-merge"),
    verifyPolicy: vi.fn(async () => true),
  };
}

test("mints minimal scopes for assemble and verifies app + policy before land", async () => {
  const { mint, resolveSlug, verifyPolicy } = makeActivityMocks();
  const execute = vi.fn(async () => ({
    kind: "assembled" as const,
    baseSha,
    branchName: "merge-train/MT-1-a1",
    trainSha: "c".repeat(40),
    included: [{ batchId: "MB-1", expectedTreeSha: "d".repeat(40) }],
    evicted: [],
  }));

  const assembled = await claimAndRunMergeTrainImpl(requestId, resultId, {
    env,
    signal,
    release,
    mint,
    resolveSlug,
    verifyPolicy,
    execute,
    request: vi.fn(async () => Response.json({ work: trainWork("assemble") })),
  });
  expect(assembled?.outcome.kind).toBe("assembled");
  expect(mint).toHaveBeenCalledWith(
    expect.objectContaining({
      permissions: { contents: "write", pull_requests: "read" },
    }),
  );
  expect(verifyPolicy).not.toHaveBeenCalled();

  verifyPolicy.mockResolvedValueOnce(false);
  const blockedLand = await claimAndRunMergeTrainImpl(requestId, resultId, {
    env,
    signal,
    release,
    mint,
    resolveSlug,
    verifyPolicy,
    execute,
    request: vi.fn(async () => Response.json({ work: trainWork("land") })),
  });
  expect(blockedLand?.outcome.kind).toBe("pending");
});

test("reconcile with landedAt delegates to main proof observation without spawning adapter", async () => {
  const execute = vi.fn();
  const request = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        work: trainWork("reconcile", {
          landedAt: new Date().toISOString(),
          members: [
            {
              batchId: "MB-1",
              members: [{ pr: 101, headSha }],
              status: "landed",
              expectedTreeSha: "d".repeat(40),
              githubRequestId: null,
              landedCommits: [landedSha],
            },
          ],
        }),
      }),
    )
    .mockResolvedValueOnce(Response.json([]));
  const result = await claimAndRunMergeTrainImpl(requestId, resultId, {
    env,
    signal,
    release,
    execute,
    request,
  });
  expect(result?.outcome).toMatchObject({
    kind: "landed",
    mainPipeline: { status: "pending" },
  });
  expect(execute).not.toHaveBeenCalled();
  if (result === null) throw new Error("Expected train result");

  const recorded = await recordMergeTrainResultImpl(result, {
    env,
    signal,
    request: vi.fn(async () =>
      Response.json({
        id: "MT-1",
        attempt: 1,
        revision: 3,
        state: "landed",
        baseSha,
        branchName: "merge-train/MT-1-a1",
        trainSha: "c".repeat(40),
        parentTrainId: null,
        members: [
          {
            batchId: "MB-1",
            members: [{ pr: 101, headSha }],
            status: "landed",
            expectedTreeSha: "d".repeat(40),
            githubRequestId: null,
            landedCommits: [landedSha],
          },
        ],
        reason: "Waiting",
        terminal: true,
        needsAction: false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }),
    ),
  });
  expect(recorded).toEqual({ id: "MT-1", state: "landed" });
});

test("propagates incidentId on claimed MergeTrainWork into execute for verify and land", async () => {
  const { mint, resolveSlug, verifyPolicy } = makeActivityMocks();
  const execute = vi.fn(async () => ({
    kind: "verified" as const,
  }));
  const recoveryWork = trainWork("verify", { incidentId: "INC-216" });

  const result = await claimAndRunMergeTrainImpl(requestId, resultId, {
    env,
    signal,
    release,
    mint,
    resolveSlug,
    verifyPolicy,
    execute,
    request: vi.fn(async () => Response.json({ work: recoveryWork })),
  });
  expect(result?.outcome).toEqual({ kind: "verified" });
  expect(execute).toHaveBeenCalledWith(
    recoveryWork,
    expect.objectContaining({
      MERGE_GH_TOKEN: "ghs_fixture",
      MERGE_WOODPECKER_TOKEN: "fixture-woodpecker",
    }),
    expect.any(AbortSignal),
  );
});
