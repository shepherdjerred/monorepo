import { fixtureMergeRelease } from "@shepherdjerred/ops-model/merge-release.testing.ts";
import type { MergeTrainWork } from "@shepherdjerred/ops-model/merge-train.ts";
import { expect, test, vi } from "vitest";
import {
  claimAndRunMergeTrainImpl,
  recordMergeTrainResultImpl,
} from "./merge-train.ts";
import { spawnToolkitTrain } from "./merge-shared.ts";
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

test.each([true, false])(
  "exact main workflow clocks follow the evidence capability %s",
  async (enabled) => {
    const work = trainWork("reconcile", {
      ...(enabled ? { evidenceEnabled: true } : {}),
      landedAt: new Date().toISOString(),
      members: trainWork("reconcile").members.map((member) => ({
        ...member,
        status: "landed",
        landedCommits: [landedSha],
      })),
    });
    const pipeline = {
      number: 22,
      event: "push",
      branch: "main",
      ref: "refs/heads/main",
      status: "success",
      commit: landedSha,
      message: "batch",
      author: "merger[bot]",
      created: 1,
      started: 2,
      finished: 6,
      forge_url: "",
      workflows: [
        { pid: 1, name: "verify", state: "success", started: 2, finished: 3 },
        { pid: 2, name: "images", state: "success", started: 3, finished: 4 },
        {
          pid: 3,
          name: "delivery-publish",
          state: "success",
          started: 4,
          finished: 6,
        },
      ],
    };
    const request = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ work }))
      .mockResolvedValueOnce(Response.json([pipeline]))
      .mockResolvedValueOnce(Response.json(pipeline));
    const result = await claimAndRunMergeTrainImpl(requestId, resultId, {
      env,
      signal,
      release,
      request,
    });
    expect(result?.outcome).toMatchObject({
      kind: "merged",
      mainPipeline: { status: "success" },
    });
    expect(request).toHaveBeenCalledTimes(3);
    if (!enabled) {
      expect(result?.outcome).not.toHaveProperty("mainWorkflows");
      return;
    }
    expect(result?.outcome).toMatchObject({
      mainWorkflows: [
        {
          name: "verify",
          state: "success",
          startedAt: "1970-01-01T00:00:02.000Z",
          finishedAt: "1970-01-01T00:00:03.000Z",
        },
        {
          name: "delivery-publish",
          state: "success",
          startedAt: "1970-01-01T00:00:04.000Z",
          finishedAt: "1970-01-01T00:00:06.000Z",
        },
      ],
    });
  },
);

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
    expect.any(Function),
  );
});

const dispatch = {
  kind: "dispatch" as const,
  batchId: "MB-1",
  githubRequestId: null,
};
const landedOutcome = {
  kind: "landed" as const,
  reason: "Landed 1/1",
  memberResults: [
    { batchId: "MB-1", status: "landed" as const, commits: [landedSha] },
  ],
};

async function landThroughHub(
  progress: () => Response,
  options: { now?: () => number } = {},
) {
  const posts: { path: string; body: unknown }[] = [];
  const answers: boolean[] = [];
  const result = await claimAndRunMergeTrainImpl(requestId, resultId, {
    env: { ...env, MERGE_GITHUB_APP_ID: String(release.appId) },
    signal,
    release,
    ...makeActivityMocks(),
    resolveSlug: async () => "merger",
    ...options,
    request: vi.fn(async (url: string, init: RequestInit) => {
      const { pathname, search } = new URL(url);
      posts.push({
        path: pathname.replace("/api/merge/internal/v1/train/", "") + search,
        body: await new Response(init.body).json(),
      });
      return pathname.endsWith("/claim")
        ? Response.json({ work: trainWork("land") })
        : progress();
    }),
    execute: async (_work, _env, _signal, record) => {
      answers.push(await record(dispatch));
      return landedOutcome;
    },
  });
  return { posts, answers, result };
}

test("stores a dispatch in Hub under the land claim's own attempt and revision", async () => {
  const { posts, answers, result } = await landThroughHub(() =>
    Response.json({ recorded: true }),
  );
  expect(answers).toEqual([true]);
  expect(posts).toEqual([
    {
      path: "claim?recordsLanding=1&splitHints=1&refill=1&evidence=1",
      body: { requestId },
    },
    {
      path: "progress",
      body: { id: "MT-1", attempt: 1, revision: 2, dispatch },
    },
  ]);
  expect(result).toMatchObject({ attempt: 1, revision: 2 });
});

test("an older Hub, a refusal or an outage never allows a dispatch", async () => {
  for (const status of [404, 409, 503]) {
    const { answers } = await landThroughHub(
      () => new Response("no", { status }),
    );
    expect(answers).toEqual([false]);
  }
});

test("starts no dispatch that the adapter budget could cut off", async () => {
  let clock = 0;
  const { posts, answers } = await landThroughHub(
    () => Response.json({ recorded: true }),
    {
      now: () => {
        const at = clock;
        clock += 140_001;
        return at;
      },
    },
  );
  expect(answers).toEqual([false]);
  expect(posts.map((entry) => entry.path)).toEqual([
    "claim?recordsLanding=1&splitHints=1&refill=1&evidence=1",
  ]);
});

test("a landed train without commits is handed back to Hub without a main proof", async () => {
  const work = trainWork("reconcile", {
    landedAt: "2026-12-25T20:16:00Z",
    members: trainWork("reconcile").members.map((member) => ({
      ...member,
      status: "needs_action" as const,
      reason: "Refused",
    })),
  });
  const result = await claimAndRunMergeTrainImpl(requestId, resultId, {
    env,
    signal,
    release,
    request: vi.fn(async () => Response.json({ work })),
  });
  expect(result?.outcome).toEqual({
    kind: "landed",
    reason: "No batch from this train landed on main.",
    memberResults: [
      {
        batchId: "MB-1",
        status: "needs_action",
        commits: [],
        githubRequestId: null,
        reason: "Refused",
      },
    ],
  });
});

function runChild(script: string, record = async () => true) {
  return spawnToolkitTrain(
    trainWork("land"),
    { MERGE_GH_TOKEN: "ghs_fixture" },
    signal,
    { record, command: [process.execPath, "-e", script] },
  );
}

const childPrelude = `
  const lines = console[Symbol.asyncIterator]();
  const work = JSON.parse((await lines.next()).value);
  const say = (value) => console.log(JSON.stringify(value));
  const ask = async (value) => { say(value); return JSON.parse((await lines.next()).value).recorded; };
`;

test("answers each landing step of the child before it continues", async () => {
  const steps: unknown[] = [];
  const outcome = await runChild(
    `${childPrelude}
    const first = await ask({ kind: "dispatch", batchId: work.members[0].batchId, githubRequestId: null });
    const second = await ask({ kind: "dispatch", batchId: "MB-1", githubRequestId: "${requestId}" });
    say({ kind: "unknown", reason: [first, second, Object.keys(process.env).filter((key) => key.startsWith("MERGE_"))].join() });`,
    vi.fn(async (...args: unknown[]) => {
      steps.push(args[0]);
      return steps.length === 1;
    }),
  );
  expect(steps).toEqual([
    dispatch,
    { ...dispatch, githubRequestId: requestId },
  ]);
  expect(outcome).toEqual({
    kind: "unknown",
    reason: "true,false,MERGE_GH_TOKEN",
  });
});

test("a child that breaks the protocol, fails or says nothing yields no outcome", async () => {
  await expect(
    runChild(`${childPrelude} console.log("not json");`),
  ).rejects.toThrow();
  await expect(
    runChild(`${childPrelude} say({ kind: "cleaned" }); process.exit(2);`),
  ).rejects.toThrow("exited unsuccessfully");
  await expect(runChild(`${childPrelude} process.exit(0);`)).rejects.toThrow(
    "exited unsuccessfully",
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

test("retries transient ECONNREFUSED and 502/503/504 strictly on idempotent Hub train claim", async () => {
  const sleep = vi.fn(async () => {
    /* instant test backoff */
  });
  const request = vi
    .fn()
    .mockRejectedValueOnce(
      Object.assign(new Error("connect ECONNREFUSED"), {
        code: "ECONNREFUSED",
      }),
    )
    .mockResolvedValueOnce(new Response("bad gateway", { status: 502 }))
    .mockResolvedValueOnce(Response.json({ work: null }));

  const result = await claimAndRunMergeTrainImpl(requestId, resultId, {
    env,
    signal,
    release,
    request,
    sleep,
  });
  expect(result).toBeNull();
  expect(request).toHaveBeenCalledTimes(3);
  expect(sleep).toHaveBeenCalledTimes(2);
});
