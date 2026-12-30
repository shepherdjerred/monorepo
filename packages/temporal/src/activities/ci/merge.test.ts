import { expect, test, vi } from "vitest";
import { fixtureMergeRelease } from "@shepherdjerred/ops-model/merge-release.testing.ts";
import type {
  MergeWork,
  MergeResult,
} from "@shepherdjerred/ops-model/merge.ts";
import { claimAndRunMergeImpl, recordMergeResultImpl } from "./merge.ts";
import { mergeAppUpdateResponse } from "./merge-bot-rebase-fixtures.ts";

const signal = new AbortController().signal;
const env = {
  OPS_HUB_URL: "https://hub.invalid",
  MERGE_WORKER_TOKEN: "fixture-worker",
  MERGE_WOODPECKER_TOKEN: "fixture-ci",
  MERGE_GITHUB_APP_ID: "123",
  MERGE_GITHUB_APP_INSTALLATION_ID: "456",
  MERGE_GITHUB_APP_PRIVATE_KEY: "fixture-key",
  GH_TOKEN: "unrelated",
};
const batch = {
  id: "MB-1",
  attempt: 1,
  revision: 3,
  mode: "single",
  members: [{ pr: 12, headSha: "b".repeat(40) }],
  prepared: {
    baseSha: "a".repeat(40),
    treeSha: "c".repeat(40),
    stackNumber: null,
  },
  githubRequestId: null,
} as const;
const requestId = crypto.randomUUID();
const resultId = crypto.randomUUID();
function fixture(kind: MergeWork["kind"]) {
  const request = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({ work: { ...batch, kind } }),
  );
  const mint = vi.fn(async () => ({
    token: "fixture-installation",
    expiresAt: new Date(),
  }));
  const execute = vi.fn(async () => ({
    kind: "pending" as const,
    reason: "Waiting for CI",
  }));
  const release = fixtureMergeRelease();
  return {
    signal,
    env,
    request,
    mint,
    execute,
    release,
    resolveSlug: vi.fn(async () => "merger"),
    verifyPolicy: vi.fn(async () => true),
  };
}

test("unprovisioned workers never claim a lease or borrow ambient credentials", async () => {
  const deps = fixture("dispatch");
  expect(
    await claimAndRunMergeImpl(requestId, resultId, {
      ...deps,
      release: { stage: "prepared" },
    }),
  ).toBeNull();
  await expect(
    claimAndRunMergeImpl(requestId, resultId, {
      ...deps,
      env: { GH_TOKEN: "ambient" },
    }),
  ).rejects.toThrow("Incomplete");
  await expect(
    claimAndRunMergeImpl(requestId, resultId, {
      ...deps,
      env: { MERGE_WORKER_TOKEN: "incomplete" },
    }),
  ).rejects.toThrow("Incomplete");
  expect(deps.request).not.toHaveBeenCalled();
  expect(deps.mint).not.toHaveBeenCalled();
});

test.each(["prepare", "reconcile"] as const)(
  "scopes %s to read access and binds the result to one claim",
  async (kind) => {
    const deps = fixture(kind);
    const result = await claimAndRunMergeImpl(requestId, resultId, deps);
    expect(deps.request).toHaveBeenCalledWith(
      "https://hub.invalid/api/merge/internal/v1/claim",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ requestId }),
        headers: expect.objectContaining({
          Authorization: "Bearer fixture-worker",
        }),
      }),
    );
    expect(deps.mint).toHaveBeenCalledWith(
      expect.objectContaining({
        repositories: ["monorepo"],
        permissions: expect.objectContaining({
          contents: "read",
          pull_requests: "read",
        }),
      }),
    );
    expect(deps.execute).toHaveBeenCalledWith(
      { ...batch, kind },
      {
        MERGE_GH_TOKEN: "fixture-installation",
        ...(kind === "reconcile"
          ? {}
          : { MERGE_WOODPECKER_TOKEN: "fixture-ci" }),
      },
      expect.any(AbortSignal),
    );
    expect(result).toMatchObject({
      id: batch.id,
      attempt: 1,
      revision: 3,
      requestId: resultId,
      outcome: { kind: "pending" },
    });
  },
);

test.each([
  [crypto.randomUUID(), "write"],
  ["invalid-receipt", "read"],
] as const)(
  "reconciles %s with only the required installation grants",
  async (githubRequestId, contents) => {
    const deps = fixture("reconcile");
    const work = { ...batch, kind: "reconcile", githubRequestId };
    deps.request.mockResolvedValueOnce(Response.json({ work }));
    await claimAndRunMergeImpl(requestId, resultId, deps);
    expect(deps.mint).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        repositories: ["monorepo"],
        permissions: { contents, pull_requests: "read" },
      }),
    );
    expect(deps.execute).toHaveBeenCalledExactlyOnceWith(
      work,
      { MERGE_GH_TOKEN: "fixture-installation" },
      expect.any(AbortSignal),
    );
    expect(deps.verifyPolicy).not.toHaveBeenCalled();
  },
);

test("a renamed or wrong App is stopped before minting a dispatch credential", async () => {
  const deps = fixture("dispatch");
  deps.resolveSlug.mockResolvedValue("other");
  const result = await claimAndRunMergeImpl(requestId, resultId, deps);
  expect(result?.outcome.kind).toBe("needs-action");
  expect(deps.mint).not.toHaveBeenCalled();
  expect(deps.execute).not.toHaveBeenCalled();
});

test("dispatch refuses policy drift or a mismatched numeric App ID", async () => {
  const deps = fixture("dispatch");
  deps.verifyPolicy.mockResolvedValue(false);
  const first = await claimAndRunMergeImpl(requestId, resultId, deps);
  expect(first?.outcome.kind).toBe("needs-action");
  deps.verifyPolicy.mockResolvedValue(true);
  const second = await claimAndRunMergeImpl(requestId, resultId, {
    ...deps,
    env: { ...env, MERGE_GITHUB_APP_ID: "999" },
  });
  expect(second?.outcome.kind).toBe("needs-action");
  expect(deps.execute).not.toHaveBeenCalled();
});

test("pre-dispatch token failures do not reserve the writer for an unattempted write", async () => {
  const deps = fixture("dispatch");
  deps.mint.mockRejectedValue(new Error("sensitive"));
  const result = await claimAndRunMergeImpl(requestId, resultId, deps);
  expect(result?.outcome.kind).toBe("pending");
  expect(JSON.stringify(result)).not.toContain("sensitive");
  expect(deps.execute).not.toHaveBeenCalled();
});

test("a lost dispatch response yields only an ambiguous receipt", async () => {
  const deps = fixture("dispatch");
  deps.execute.mockRejectedValue(new Error("untrusted output"));
  const result = await claimAndRunMergeImpl(requestId, resultId, deps);
  expect(result?.outcome.kind).toBe("unknown");
  expect(JSON.stringify(result)).not.toContain("untrusted output");
  expect(deps.execute).toHaveBeenCalledTimes(1);
  expect(deps.request).toHaveBeenCalledTimes(1);
});

test("GitHub landing releases waiters before CI, and proof claims never mint or dispatch", async () => {
  const deps = fixture("dispatch");
  const commits = ["a".repeat(40)];
  const first = await claimAndRunMergeImpl(requestId, resultId, {
    ...deps,
    execute: async () => ({ kind: "merged", commits }),
  });
  expect(first?.outcome).toMatchObject({ kind: "landed", commits });
  const next = fixture("reconcile");
  next.request
    .mockResolvedValueOnce(
      Response.json({
        work: {
          ...batch,
          kind: "reconcile",
          landedCommits: commits,
          landedAt: new Date().toISOString(),
        },
      }),
    )
    .mockResolvedValueOnce(Response.json([]));
  const result = await claimAndRunMergeImpl(requestId, resultId, next);
  expect(result?.outcome).toMatchObject({
    kind: "landed",
    mainPipeline: { status: "pending" },
  });
  expect(next.execute).not.toHaveBeenCalled();
  expect(next.mint).not.toHaveBeenCalled();
  expect(next.request).toHaveBeenLastCalledWith(
    expect.stringContaining(
      "https://woodpecker.sjer.red/api/repos/1/pipelines?",
    ),
    expect.objectContaining({
      headers: expect.objectContaining({ authorization: "Bearer fixture-ci" }),
    }),
  );
});

test("posts the frozen result idempotently and fails closed on Hub denial", async () => {
  const result: MergeResult = {
    requestId: resultId,
    id: batch.id,
    attempt: 1,
    revision: 3,
    outcome: { kind: "submitted", githubRequestId: "receipt" },
  };
  const request = vi.fn(async () =>
    Response.json({
      ...batch,
      state: "reconciling",
      needsAction: false,
      terminal: false,
      reason: null,
      commits: [],
      queuePosition: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }),
  );
  expect(await recordMergeResultImpl(result, { env, signal, request })).toEqual(
    { id: batch.id, state: "reconciling" },
  );
  expect(request).toHaveBeenCalledWith(
    "https://hub.invalid/api/merge/internal/v1/result",
    expect.objectContaining({
      body: JSON.stringify(result),
    }),
  );
  request.mockResolvedValue(new Response(null, { status: 403 }));
  await expect(
    recordMergeResultImpl(result, { env, signal, request }),
  ).rejects.toMatchObject({ nonRetryable: true });
});

test("single-PR bot batch blocked for stale base auto-rebases and retries once, then stops on attempt 2", async () => {
  const newSha = "e".repeat(40);
  const now = new Date().toISOString();
  const mint = vi.fn(async () => ({
    token: "ghs_rebase",
    expiresAt: new Date(Date.now() + 60_000),
  }));
  let pullReads = 0;
  const request = vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith("/api/merge/internal/v1/result")) {
      return Response.json({
        ...batch,
        state: "needs-action",
        needsAction: true,
        terminal: false,
        reason: `PR #12 at ${batch.members[0].headSha} needs parent ${"a".repeat(40)}.`,
        commits: [],
        queuePosition: null,
        createdAt: now,
        updatedAt: now,
      });
    }
    if (url.endsWith("/api/merge/internal/v1/bot-rebase-checkpoint")) {
      return Response.json({
        ...batch,
        state: "needs-action",
        needsAction: true,
        terminal: false,
        reason: `PR #12 at ${batch.members[0].headSha} needs parent ${"a".repeat(40)}.`,
        botRebasePending: {
          pr: 12,
          previousHeadSha: batch.members[0].headSha,
          expectedUpdateFromSha: batch.members[0].headSha,
          requestedAt: now,
        },
        commits: [],
        queuePosition: null,
        createdAt: now,
        updatedAt: now,
      });
    }
    if (url.endsWith("/pulls/12") && (init.method ?? "GET") === "GET") {
      pullReads += 1;
      return Response.json({
        number: 12,
        state: "open",
        draft: false,
        merged: false,
        mergeable: true,
        mergeable_state: "behind",
        head: { sha: pullReads === 1 ? batch.members[0].headSha : newSha },
        base: { ref: "main" },
        user: { login: "renovate[bot]", type: "Bot" },
      });
    }
    if (url.endsWith("/pulls/12/update-branch") && init.method === "PUT") {
      return Response.json({ message: "Updating branch" }, { status: 202 });
    }
    if (url.endsWith("/api/merge/internal/v1/bot-retry")) {
      return Response.json({
        ...batch,
        attempt: 2,
        members: [{ pr: 12, headSha: newSha }],
        state: "queued",
        needsAction: false,
        terminal: false,
        reason: null,
        commits: [],
        queuePosition: 1,
        createdAt: now,
        updatedAt: now,
      });
    }
    const updated = mergeAppUpdateResponse(
      url,
      newSha,
      batch.members[0].headSha,
    );
    if (updated !== null) return updated;
    throw new Error(`Unexpected request: ${url}`);
  });

  const first = await recordMergeResultImpl(
    {
      requestId: resultId,
      id: batch.id,
      attempt: 1,
      revision: 3,
      outcome: {
        kind: "needs-action",
        reason: `PR #12 at ${batch.members[0].headSha} needs parent ${"a".repeat(40)}.`,
        affectedPr: 12,
      },
    },
    {
      env,
      signal,
      request,
      mint,
      sleep: async () => {
        /* no-op */
      },
    },
  );
  expect(first).toEqual({ id: batch.id, state: "queued" });

  // Second eviction on attempt 2 must stay needs-action with zero GitHub calls.
  const secondRequest = vi.fn(async () =>
    Response.json({
      ...batch,
      attempt: 2,
      members: [{ pr: 12, headSha: newSha }],
      state: "needs-action",
      needsAction: true,
      terminal: false,
      reason: `PR #12 at ${newSha} needs parent ${"d".repeat(40)}.`,
      commits: [],
      queuePosition: null,
      createdAt: now,
      updatedAt: now,
    }),
  );
  const second = await recordMergeResultImpl(
    {
      requestId: crypto.randomUUID(),
      id: batch.id,
      attempt: 2,
      revision: 5,
      outcome: {
        kind: "needs-action",
        reason: `PR #12 at ${newSha} needs parent ${"d".repeat(40)}.`,
        affectedPr: 12,
      },
    },
    {
      env,
      signal,
      request: secondRequest,
      mint,
      sleep: async () => {
        /* no-op */
      },
    },
  );
  expect(second).toEqual({ id: batch.id, state: "needs-action" });
  expect(secondRequest).toHaveBeenCalledTimes(1);
});

test("defers bot-retry when update-branch head lags and resumes durably on next tick without a second GitHub write", async () => {
  const newSha = "f".repeat(40);
  const now = new Date().toISOString();
  const checkpoint = {
    pr: 12,
    previousHeadSha: batch.members[0].headSha,
    expectedUpdateFromSha: batch.members[0].headSha,
    requestedAt: now,
  };
  const pendingBatch = {
    ...batch,
    state: "needs-action",
    needsAction: true,
    terminal: false,
    reason: `PR #12 at ${batch.members[0].headSha} needs parent ${"a".repeat(40)}.`,
    botRebasePending: checkpoint,
    commits: [],
    queuePosition: null,
    createdAt: now,
    updatedAt: now,
  };
  const mint = vi.fn(async () => ({
    token: "ghs_rebase",
    expiresAt: new Date(Date.now() + 60_000),
  }));

  // Tick 1: GitHub returns 202, but all 3 poll reads still return the old SHA.
  // Worker must NOT call bot-retry with the unchanged SHA.
  const tick1Calls: string[] = [];
  const tick1Request = vi.fn(async (url: string, init: RequestInit) => {
    tick1Calls.push(`${init.method ?? "GET"} ${url}`);
    if (url.endsWith("/api/merge/internal/v1/result")) {
      return Response.json({ ...pendingBatch, botRebasePending: undefined });
    }
    if (url.endsWith("/api/merge/internal/v1/bot-rebase-checkpoint")) {
      return Response.json(pendingBatch);
    }
    if (url.endsWith("/pulls/12")) {
      return Response.json({
        number: 12,
        state: "open",
        draft: false,
        merged: false,
        mergeable: true,
        mergeable_state: "behind",
        head: { sha: batch.members[0].headSha },
        base: { ref: "main" },
        user: { login: "long-summer-intern[bot]", type: "Bot" },
      });
    }
    if (url.endsWith("/pulls/12/update-branch")) {
      return Response.json({ message: "Updating branch" }, { status: 202 });
    }
    throw new Error(`Unexpected tick1 request: ${url}`);
  });
  const first = await recordMergeResultImpl(
    {
      requestId: resultId,
      id: batch.id,
      attempt: 1,
      revision: 3,
      outcome: {
        kind: "needs-action",
        reason: pendingBatch.reason,
        affectedPr: 12,
      },
    },
    {
      env,
      signal,
      request: tick1Request,
      mint,
      sleep: async () => {
        /* no-op */
      },
    },
  );
  expect(first).toEqual({ id: batch.id, state: "needs-action" });
  expect(tick1Calls.some((c) => c.includes("/bot-retry"))).toBe(false);

  // Tick 2: Hub /claim returns pendingBotRebases; PR head is now updated, and
  // first Hub bot-retry transiently fails with 503. Tick 3 reconciles cleanly
  // without ever issuing a second PUT /update-branch write.
  let retryAttempts = 0;
  for (const shouldSucceed of [false, true]) {
    const calls: string[] = [];
    const req = vi.fn(async (url: string, init: RequestInit) => {
      calls.push(`${init.method ?? "GET"} ${url}`);
      if (url.endsWith("/api/merge/internal/v1/claim")) {
        return Response.json({ work: null, pendingBotRebases: [pendingBatch] });
      }
      if (url.endsWith("/pulls/12")) {
        return Response.json({
          number: 12,
          state: "open",
          draft: false,
          merged: false,
          mergeable: true,
          mergeable_state: "clean",
          head: { sha: newSha },
          base: { ref: "main" },
          user: { login: "long-summer-intern[bot]", type: "Bot" },
        });
      }
      if (url.endsWith("/api/merge/internal/v1/bot-retry")) {
        retryAttempts += 1;
        if (!shouldSucceed) {
          return new Response("Hub unavailable", { status: 503 });
        }
        return Response.json({
          ...pendingBatch,
          attempt: 2,
          state: "queued",
          needsAction: false,
          botRebasePending: undefined,
          members: [{ pr: 12, headSha: newSha }],
          reason: null,
        });
      }
      const updated = mergeAppUpdateResponse(
        url,
        newSha,
        batch.members[0].headSha,
      );
      if (updated !== null) return updated;
      throw new Error(`Unexpected reconcile request: ${url}`);
    });
    expect(
      await claimAndRunMergeImpl(crypto.randomUUID(), crypto.randomUUID(), {
        env,
        signal,
        request: req,
        mint,
        release: fixtureMergeRelease(),
      }),
    ).toBeNull();
    expect(calls.some((c) => c.includes("/update-branch"))).toBe(false);
    expect(calls.some((c) => c.includes("/bot-retry"))).toBe(true);
  }
  expect(retryAttempts).toBe(2);
});

test("retries transient ECONNREFUSED, ECONNRESET, and 503 strictly on idempotent Hub claim", async () => {
  const sleep = vi.fn(async () => {
    /* instant test backoff */
  });
  const deps = fixture("prepare");
  deps.request
    .mockRejectedValueOnce(
      Object.assign(new Error("connect ECONNREFUSED 10.0.0.1:7341"), {
        code: "ECONNREFUSED",
      }),
    )
    .mockRejectedValueOnce(
      new TypeError("fetch failed", {
        cause: Object.assign(new Error("socket hang up"), {
          code: "ECONNRESET",
        }),
      }),
    )
    .mockResolvedValueOnce(new Response("restarting", { status: 503 }))
    .mockResolvedValueOnce(
      Response.json({ work: { ...batch, kind: "prepare" } }),
    );

  const result = await claimAndRunMergeImpl(requestId, resultId, {
    ...deps,
    sleep,
  });
  expect(result?.outcome).toEqual({
    kind: "pending",
    reason: "Waiting for CI",
  });
  expect(deps.request).toHaveBeenCalledTimes(4);
  expect(sleep).toHaveBeenCalledTimes(3);
  expect(deps.execute).toHaveBeenCalledTimes(1);
});

test("never retries 4xx Hub rejections on claim or transient errors on non-claim posts", async () => {
  const sleep = vi.fn(async () => {
    /* instant test backoff */
  });
  const deniedClaim = fixture("prepare");
  deniedClaim.request.mockResolvedValueOnce(
    new Response("forbidden", { status: 403 }),
  );
  await expect(
    claimAndRunMergeImpl(requestId, resultId, { ...deniedClaim, sleep }),
  ).rejects.toMatchObject({ nonRetryable: true });
  expect(deniedClaim.request).toHaveBeenCalledTimes(1);
  expect(sleep).not.toHaveBeenCalled();

  const refusedResult = vi.fn().mockRejectedValueOnce(
    Object.assign(new Error("connect ECONNREFUSED"), {
      code: "ECONNREFUSED",
    }),
  );
  const result: MergeResult = {
    requestId: resultId,
    id: batch.id,
    attempt: 1,
    revision: 3,
    outcome: { kind: "pending", reason: "Waiting" },
  };
  await expect(
    recordMergeResultImpl(result, {
      env,
      signal,
      request: refusedResult,
      sleep,
    }),
  ).rejects.toThrow("ECONNREFUSED");
  expect(refusedResult).toHaveBeenCalledTimes(1);
  expect(sleep).not.toHaveBeenCalled();
});

test("claim tick advertises stale-main-proofs capability and backfills covered historical merged rows", async () => {
  const now = new Date().toISOString();
  const failedCommit = "d".repeat(40);
  const greenCommit = "e".repeat(40);
  const staleBatch = {
    ...batch,
    id: "MB-88",
    state: "merged" as const,
    terminal: true,
    needsAction: true,
    reason: null,
    commits: [failedCommit],
    mainPipeline: {
      status: "failed" as const,
      id: 20,
      url: "https://woodpecker.sjer.red/repos/1/pipeline/20",
      urls: ["https://woodpecker.sjer.red/repos/1/pipeline/20"],
      reason: "Exact main push did not finish successfully (failure)",
      duplicateCount: 0,
    },
    queuePosition: null,
    createdAt: now,
    updatedAt: now,
  };
  let sawCapabilityHeader = false;
  const coveredPosts: unknown[] = [];
  const request = vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith("/api/merge/internal/v1/claim")) {
      sawCapabilityHeader =
        new Headers(init.headers).get("X-Merge-Capabilities") ===
        "stale-main-proofs";
      return Response.json({ work: null, staleMainProofs: [staleBatch] });
    }
    if (url.startsWith("https://woodpecker.sjer.red/api/repos/1/pipelines")) {
      const greenRun = {
        number: 25,
        event: "push",
        branch: "main",
        ref: "refs/heads/main",
        status: "success",
        commit: greenCommit,
        message: "later green",
        started: 1,
        finished: 2,
        created: 1,
        author: "merger[bot]",
        forge_url: "",
        workflows: [
          { pid: 1, name: "verify", state: "success" },
          { pid: 2, name: "delivery-publish", state: "success" },
        ],
      };
      return url.includes("?")
        ? Response.json([greenRun])
        : Response.json(greenRun);
    }
    if (url.endsWith("/api/merge/internal/v1/covered-main")) {
      const raw = typeof init.body === "string" ? init.body : "";
      coveredPosts.push(JSON.parse(raw));
      return Response.json({
        ...staleBatch,
        needsAction: false,
        mainPipeline: {
          ...staleBatch.mainPipeline,
          status: "covered-by-later-main",
        },
      });
    }
    throw new Error(`Unexpected backfill claim request: ${url}`);
  });

  expect(
    await claimAndRunMergeImpl(crypto.randomUUID(), crypto.randomUUID(), {
      env,
      signal,
      request,
      isAncestor: async (anc, desc) =>
        anc === failedCommit && desc === greenCommit,
      release: fixtureMergeRelease(),
    }),
  ).toBeNull();
  expect(sawCapabilityHeader).toBe(true);
  expect(coveredPosts).toEqual([
    expect.objectContaining({
      id: "MB-88",
      coveredBy: {
        id: 25,
        url: "https://woodpecker.sjer.red/repos/1/pipeline/25",
        commit: greenCommit,
      },
    }),
  ]);
});
