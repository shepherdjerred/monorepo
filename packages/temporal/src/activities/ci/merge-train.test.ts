import { fixtureMergeRelease } from "@shepherdjerred/ops-model/merge-release.testing.ts";
import type { MergeTrainWork } from "@shepherdjerred/ops-model/merge-train.ts";
import { expect, test, vi } from "vitest";
import {
  claimAndRunMergeTrainImpl,
  recordMergeTrainResultImpl,
} from "./merge-train.ts";
import { mergeAppUpdateResponse } from "./merge-bot-rebase-fixtures.ts";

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
  expect(mint).toHaveBeenCalledWith(
    expect.objectContaining({
      permissions: {
        contents: "write",
        pull_requests: "read",
        checks: "read",
        statuses: "read",
      },
    }),
  );
  expect(execute).toHaveBeenCalledWith(
    recoveryWork,
    expect.objectContaining({
      MERGE_GH_TOKEN: "ghs_fixture",
      MERGE_WOODPECKER_TOKEN: "fixture-woodpecker",
    }),
    expect.any(AbortSignal),
  );
});

const updatedHeadSha = "3".repeat(40);
const instantSleep = async () => {
  /* Deterministic test clock. */
};

function makeBatchStatus(overrides: Record<string, unknown> = {}) {
  const now = new Date().toISOString();
  return {
    id: "MB-1",
    attempt: 1,
    revision: 3,
    mode: "single",
    members: [{ pr: 101, headSha }],
    prepared: null,
    githubRequestId: null,
    state: "needs-action",
    needsAction: true,
    terminal: false,
    reason: `PR #101 at ${headSha} needs parent ${baseSha}.`,
    commits: [],
    queuePosition: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeTrainStatus(overrides: Record<string, unknown> = {}) {
  const now = new Date().toISOString();
  return {
    id: "MT-1",
    attempt: 1,
    revision: 3,
    state: "failed",
    baseSha,
    branchName: null,
    trainSha: null,
    parentTrainId: null,
    members: [
      {
        batchId: "MB-1",
        members: [{ pr: 101, headSha }],
        status: "evicted_conflict",
        expectedTreeSha: null,
        githubRequestId: null,
        landedCommits: [],
      },
    ],
    reason: "All 1 batch(es) conflicted or changed during assembly.",
    terminal: true,
    needsAction: false,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makePullPayload(input: {
  sha?: string;
  login: string;
  type: "Bot" | "User";
  mergeable?: boolean;
}) {
  const mergeable = input.mergeable ?? true;
  return {
    number: 101,
    state: "open",
    draft: false,
    merged: false,
    mergeable,
    mergeable_state: mergeable ? "behind" : "dirty",
    head: { sha: input.sha ?? headSha },
    base: { ref: "main" },
    user: { login: input.login, type: input.type },
  };
}

function makeAllEvictedTrainResult() {
  return {
    requestId: resultId,
    id: "MT-1",
    attempt: 1,
    revision: 2,
    outcome: {
      kind: "all-evicted" as const,
      evicted: [
        {
          batchId: "MB-1",
          pr: 101,
          reason:
            "PR #101 changed state or head before Merge Train assembly. Resubmit with the current head.",
        },
      ],
      reason: "All 1 batch(es) evicted",
    },
  };
}

function makeLandedStaleBaseTrainResult(attempt = 1, revision = 2) {
  return {
    requestId: resultId,
    id: "MT-1",
    attempt,
    revision,
    outcome: {
      kind: "landed" as const,
      reason: "No train batches could land on GitHub.",
      memberResults: [
        {
          batchId: "MB-1",
          status: "needs_action" as const,
          commits: [],
          reason:
            "GitHub rejected Merge Train landing (Base branch was modified. Review and try the merge again.)",
        },
      ],
    },
  };
}

test("evicted allowlisted bot PR for stale base checkpoints, updates branch, and retries once", async () => {
  const { mint } = makeActivityMocks();
  const calls: { method: string; url: string; body?: string }[] = [];
  let pullReads = 0;

  const request = vi.fn(async (url: string, init: RequestInit) => {
    const method = init.method ?? "GET";
    calls.push({
      method,
      url,
      ...(typeof init.body === "string" ? { body: init.body } : {}),
    });
    if (url.endsWith("/api/merge/internal/v1/train/result")) {
      return Response.json(makeTrainStatus());
    }
    if (url.endsWith("/api/merge/internal/v1/batches/MB-1")) {
      return Response.json(makeBatchStatus());
    }
    if (
      method === "POST" &&
      url.endsWith("/api/merge/internal/v1/bot-rebase-checkpoint")
    ) {
      return Response.json(
        makeBatchStatus({
          botRebasePending: {
            pr: 101,
            previousHeadSha: headSha,
            expectedUpdateFromSha: headSha,
            requestedAt: new Date().toISOString(),
          },
        }),
      );
    }
    if (method === "GET" && url.endsWith("/pulls/101")) {
      pullReads += 1;
      return Response.json(
        makePullPayload({
          sha: pullReads === 1 ? headSha : updatedHeadSha,
          login: "long-summer-intern[bot]",
          type: "Bot",
        }),
      );
    }
    if (method === "PUT" && url.endsWith("/pulls/101/update-branch")) {
      return Response.json({ message: "Updating branch" }, { status: 202 });
    }
    if (method === "POST" && url.endsWith("/api/merge/internal/v1/bot-retry")) {
      return Response.json(
        makeBatchStatus({
          attempt: 2,
          state: "queued",
          needsAction: false,
          members: [{ pr: 101, headSha: updatedHeadSha }],
          reason: null,
        }),
      );
    }
    const updated = mergeAppUpdateResponse(url, updatedHeadSha, headSha);
    if (updated !== null) return updated;
    throw new Error(`Unexpected request: ${method} ${url}`);
  });

  await recordMergeTrainResultImpl(makeAllEvictedTrainResult(), {
    env,
    signal,
    mint,
    request,
    sleep: instantSleep,
  });

  const checkpointIndex = calls.findIndex((entry) =>
    entry.url.endsWith("/api/merge/internal/v1/bot-rebase-checkpoint"),
  );
  const updateIndex = calls.findIndex((entry) =>
    entry.url.endsWith("/pulls/101/update-branch"),
  );
  expect(checkpointIndex).toBeGreaterThan(-1);
  expect(updateIndex).toBeGreaterThan(checkpointIndex);
  expect(JSON.parse(calls[updateIndex]?.body ?? "{}")).toEqual({
    expected_head_sha: headSha,
  });
  const retryCall = calls.find((entry) =>
    entry.url.endsWith("/api/merge/internal/v1/bot-retry"),
  );
  expect(retryCall?.method).toBe("POST");
  expect(JSON.parse(retryCall?.body ?? "{}")).toMatchObject({
    id: "MB-1",
    pr: 101,
    previousHeadSha: headSha,
    headSha: updatedHeadSha,
  });
});

test("second eviction on already-retried attempt or Hub-rejected checkpoint stays needs_action (strict cap = 1)", async () => {
  const { mint } = makeActivityMocks();
  const calls: string[] = [];

  const request = vi.fn(async (url: string) => {
    calls.push(url);
    if (url.endsWith("/api/merge/internal/v1/train/result")) {
      return Response.json(makeTrainStatus());
    }
    if (url.endsWith("/api/merge/internal/v1/batches/MB-1")) {
      return Response.json(makeBatchStatus({ attempt: 2 }));
    }
    throw new Error(`Unexpected call after cap: ${url}`);
  });

  await recordMergeTrainResultImpl(makeLandedStaleBaseTrainResult(2, 3), {
    env,
    signal,
    mint,
    request,
    sleep: instantSleep,
  });

  expect(calls.some((url) => url.includes("/update-branch"))).toBe(false);
  expect(calls.some((url) => url.includes("/bot-retry"))).toBe(false);
  expect(mint).not.toHaveBeenCalled();

  // If Hub rejects checkpoint (409, e.g. already settled/conflicted), never write to GitHub.
  const rejectedCalls: string[] = [];
  const rejectedRequest = vi.fn(async (url: string) => {
    rejectedCalls.push(url);
    if (url.endsWith("/api/merge/internal/v1/train/result")) {
      return Response.json(makeTrainStatus());
    }
    if (url.endsWith("/api/merge/internal/v1/batches/MB-1")) {
      return Response.json(makeBatchStatus({ attempt: 1 }));
    }
    if (url.endsWith("/pulls/101")) {
      return Response.json(
        makePullPayload({ login: "renovate[bot]", type: "Bot" }),
      );
    }
    if (url.endsWith("/api/merge/internal/v1/bot-rebase-checkpoint")) {
      return Response.json({ error: "already settled" }, { status: 409 });
    }
    throw new Error(`Unexpected call after Hub checkpoint refusal: ${url}`);
  });
  await recordMergeTrainResultImpl(makeAllEvictedTrainResult(), {
    env,
    signal,
    mint,
    request: rejectedRequest,
    sleep: instantSleep,
  });
  expect(rejectedCalls.some((url) => url.includes("/update-branch"))).toBe(
    false,
  );
  expect(rejectedCalls.some((url) => url.includes("/bot-retry"))).toBe(false);
});

async function runStaleBaseLandScenario(options: {
  pull: Parameters<typeof makePullPayload>[0];
  updateStatus?: number;
}) {
  const { mint } = makeActivityMocks();
  const calls: string[] = [];
  const request = vi.fn(async (url: string, init: RequestInit) => {
    calls.push(`${init.method ?? "GET"} ${url}`);
    if (url.endsWith("/api/merge/internal/v1/train/result")) {
      return Response.json(makeTrainStatus());
    }
    if (url.endsWith("/api/merge/internal/v1/batches/MB-1")) {
      return Response.json(makeBatchStatus());
    }
    if (url.endsWith("/api/merge/internal/v1/bot-rebase-checkpoint")) {
      return Response.json(makeBatchStatus());
    }
    if (url.endsWith("/pulls/101")) {
      return Response.json(makePullPayload(options.pull));
    }
    if (
      url.endsWith("/pulls/101/update-branch") &&
      options.updateStatus !== undefined
    ) {
      return Response.json(
        { message: "merge conflict between base and head" },
        { status: options.updateStatus },
      );
    }
    throw new Error(`Unexpected request: ${url}`);
  });
  await recordMergeTrainResultImpl(makeLandedStaleBaseTrainResult(), {
    env,
    signal,
    mint,
    request,
    sleep: instantSleep,
  });
  return calls;
}

test("human and non-allowlisted PRs are never auto-rebased", async () => {
  const calls = await runStaleBaseLandScenario({
    pull: { login: "shepherdjerred", type: "User" },
  });
  expect(calls.some((entry) => entry.includes("/update-branch"))).toBe(false);
  expect(calls.some((entry) => entry.includes("/bot-retry"))).toBe(false);
});

test.each([
  { scenario: "422 from update-branch", mergeable: true, updateStatus: 422 },
  { scenario: "mergeable === false", mergeable: false, updateStatus: 202 },
] as const)(
  "real merge conflict ($scenario) stays needs_action cleanly without retrying",
  async ({ mergeable, updateStatus }) => {
    const calls = await runStaleBaseLandScenario({
      pull: { login: "renovate[bot]", type: "Bot", mergeable },
      updateStatus,
    });
    expect(calls.some((entry) => entry.includes("/bot-retry"))).toBe(false);
    expect(calls.some((entry) => entry.includes("/update-branch"))).toBe(
      mergeable,
    );
  },
);
