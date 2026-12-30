import { expect, test, vi } from "vitest";
import {
  MergeMainCoverageRequestSchema,
  MergeTrainMainCoverageRequestSchema,
  type MergeStatus,
} from "@shepherdjerred/ops-model/merge.ts";
import type { MergeTrainStatus } from "@shepherdjerred/ops-model/merge-train.ts";
import { observeMergeMain } from "./merge-main.ts";
import type { AncestorChecker } from "@shepherdjerred/ops-model/merge/main-proof.ts";
import {
  backfillCoveredMainProofs,
  backfillCoveredTrainMainProofs,
  createGitHubAncestorChecker,
  MAX_STALE_MAIN_BACKFILL_PER_TICK,
} from "./merge-main-backfill.ts";

const tip = "b".repeat(40);
const previous = "a".repeat(40);
const newer = "c".repeat(40);
const commits = [previous, tip];
function run(number: number, status = "success", commit = tip) {
  return {
    number,
    event: "push",
    branch: "main",
    ref: "refs/heads/main",
    status,
    commit,
    message: "batch",
    started: 0,
    finished: 2,
    created: 1,
    author: "merger[bot]",
    forge_url: "",
    workflows: ["verify", "delivery-publish"].map((name, index) => ({
      pid: index + 1,
      name,
      state: status,
    })),
  };
}
const url = (number: number) =>
  "https://woodpecker.sjer.red/repos/1/pipeline/" + String(number);
const base = {
  commits,
  signal: new AbortController().signal,
  token: "test-ci",
};
function inspect(
  runs: ReturnType<typeof run>[],
  expired = false,
  isAncestor?: AncestorChecker,
) {
  const request = vi.fn(async (endpoint: string) => {
    if (endpoint.includes("?")) return Response.json(runs);
    return Response.json(
      runs.find((item) => endpoint.endsWith("/" + String(item.number))),
    );
  });
  return observeMergeMain({
    ...base,
    request,
    ...(isAncestor === undefined ? {} : { isAncestor }),
    landedAt: new Date(expired ? 0 : Date.now()).toISOString(),
  });
}

test("only an exact tip push with successful verification and registration qualifies", async () => {
  const matching = run(2);
  const result = await inspect([
    run(1, "success", previous),
    matching,
    matching,
    run(3, "success", newer),
    { ...run(4), event: "pull_request" },
    { ...run(5), ref: "refs/heads/other" },
  ]);
  expect(result).toMatchObject({
    kind: "merged",
    commits,
    mainPipeline: {
      status: "success",
      id: 2,
      url: url(2),
      duplicateCount: 0,
      urls: [url(2)],
    },
  });
  const unregistered = { ...run(2), workflows: run(2).workflows.slice(0, 1) };
  expect(await inspect([unregistered])).toMatchObject({
    mainPipeline: { status: "failed" },
  });
});

test("duplicate webhooks with competing publications are ambiguous in either order", async () => {
  for (const runs of [
    [run(3), run(4)],
    [run(4), run(3)],
    [run(3), { ...run(4, "canceled"), started: 1 }],
  ]) {
    expect(await inspect(runs)).toMatchObject({
      kind: "merged",
      mainPipeline: {
        status: "ambiguous",
        duplicateCount: 1,
        urls: [url(3), url(4)],
      },
    });
  }
});

test("a canceled duplicate that never started cannot mask the physical count", async () => {
  expect(await inspect([run(4, "canceled"), run(3)])).toMatchObject({
    kind: "merged",
    mainPipeline: {
      status: "success",
      id: 3,
      duplicateCount: 1,
      urls: [url(3), url(4)],
    },
  });
  expect(await inspect([run(4, "running"), run(3)])).toMatchObject({
    kind: "landed",
    mainPipeline: { status: "pending", duplicateCount: 1 },
  });
});

test("superseding pushes never provide a green verdict for an older tip", async () => {
  expect(
    await inspect([run(3, "canceled"), run(4, "success", newer)]),
  ).toMatchObject({
    kind: "merged",
    mainPipeline: { status: "superseded", id: 3, urls: [url(3)] },
  });
  expect(
    await inspect([run(3, "failure"), run(4, "success", newer)]),
  ).toMatchObject({
    kind: "merged",
    mainPipeline: { status: "failed", id: 3 },
  });
  expect(await inspect([run(4, "success", newer)])).toMatchObject({
    kind: "landed",
    mainPipeline: { status: "pending", urls: [] },
  });
});

test("a run killed at the images lock after verify is superseded", async () => {
  const waiting = {
    ...run(3, "killed"),
    workflows: [
      { pid: 1, name: "verify", state: "success" },
      { pid: 2, name: "images", state: "killed" },
      { pid: 3, name: "delivery-publish", state: "killed" },
    ],
  };
  expect(await inspect([waiting, run(4, "running", newer)])).toMatchObject({
    kind: "merged",
    mainPipeline: { status: "superseded", id: 3 },
  });
});

test("missing, stalled, and unavailable provider proofs end without undoing landing", async () => {
  for (const result of [
    await inspect([], true),
    await inspect([run(2, "running")], true),
    await observeMergeMain({
      ...base,
      landedAt: new Date(0).toISOString(),
      request: async () => new Response(null, { status: 503 }),
    }),
  ])
    expect(result).toMatchObject({
      kind: "merged",
      commits,
      mainPipeline: { status: "missing" },
    });
});

test("a mismatched pipeline detail cannot certify the listed push", async () => {
  const result = await observeMergeMain({
    ...base,
    landedAt: new Date().toISOString(),
    request: async (endpoint) =>
      Response.json(
        endpoint.includes("?") ? [run(1)] : run(1, "success", newer),
      ),
  });
  expect(result).toMatchObject({
    kind: "merged",
    mainPipeline: { status: "ambiguous" },
  });
});

/** Serve pages the way Woodpecker does: filter by branch, then paginate. */
function history(runs: ReturnType<typeof run>[]) {
  return async (endpoint: string) => {
    const query = new URL(endpoint).searchParams;
    if (!query.has("page")) return Response.json(run(1));
    const branch = query.get("branch");
    const start = (Number(query.get("page")) - 1) * 50;
    return Response.json(
      runs
        .filter((item) => branch === null || item.branch === branch)
        .slice(start, start + 50),
    );
  };
}

test("merge-train pushes do not exhaust the main proof scan", async () => {
  const trains = Array.from({ length: 600 }, (_, index) => ({
    ...run(1000 - index, "success", previous),
    branch: "merge-train/MT-" + String(index),
    ref: "refs/heads/merge-train/MT-" + String(index),
  }));
  expect(
    await observeMergeMain({
      ...base,
      landedAt: new Date().toISOString(),
      request: history([...trains, run(1)]),
    }),
  ).toMatchObject({
    kind: "merged",
    mainPipeline: { status: "success", id: 1, url: url(1) },
  });
});

test("main history beyond the page limit stays ambiguous", async () => {
  const pushes = Array.from({ length: 501 }, (_, index) =>
    run(1000 - index, "success", previous),
  );
  expect(
    await observeMergeMain({
      ...base,
      landedAt: new Date().toISOString(),
      request: history(pushes),
    }),
  ).toMatchObject({
    kind: "merged",
    mainPipeline: {
      status: "ambiguous",
      reason:
        "Main push history exceeds the scan page limit. Inspect Woodpecker directly.",
    },
  });
});

test("failed main push with no later green main stays failed without checking ancestry", async () => {
  const isAncestor = vi.fn<AncestorChecker>(async () => true);
  const result = await inspect(
    [run(3, "failure"), run(4, "failure", newer)],
    false,
    isAncestor,
  );
  expect(result).toMatchObject({
    kind: "merged",
    mainPipeline: { status: "failed", id: 3, url: url(3), urls: [url(3)] },
  });
  expect(isAncestor).not.toHaveBeenCalled();
});

test("failed main push covered by a later green main push flips to covered-by-later-main preserving failure evidence", async () => {
  const isAncestor = vi.fn<AncestorChecker>(
    async (ancestor, descendant) => ancestor === tip && descendant === newer,
  );
  const result = await inspect(
    [run(3, "failure"), run(4, "success", newer)],
    false,
    isAncestor,
  );
  expect(result).toMatchObject({
    kind: "merged",
    commits,
    mainPipeline: {
      status: "covered-by-later-main",
      id: 3,
      url: url(3),
      urls: [url(3)],
      duplicateCount: 0,
      reason:
        "Covered by later green main pipeline #4 (was: Exact main push did not finish successfully (failure))",
      coveredBy: { id: 4, url: url(4), commit: newer },
    },
  });
  expect(isAncestor).toHaveBeenCalledTimes(1);

  // Also covers an exact push that missed delivery-publish once a later green push verifies & publishes.
  const unregisteredExact = {
    ...run(3, "success"),
    workflows: run(3, "success").workflows.slice(0, 1),
  };
  const unregResult = await inspect(
    [unregisteredExact, run(4, "success", newer)],
    false,
    isAncestor,
  );
  expect(unregResult).toMatchObject({
    kind: "merged",
    mainPipeline: {
      status: "covered-by-later-main",
      id: 3,
      coveredBy: { id: 4, url: url(4), commit: newer },
    },
  });
});

test("failed main push is never cleared when later green push does not cover its commit or lacks registration", async () => {
  const runs = [run(3, "failure"), run(4, "success", newer)];

  // Diverged / non-ancestor commit -> stays failed.
  expect(await inspect(runs, false, async () => false)).toMatchObject({
    kind: "merged",
    mainPipeline: { status: "failed", id: 3 },
  });

  // Later green missing delivery-publish -> stays failed, never even checks ancestry.
  const unregisteredLater = [
    run(3, "failure"),
    {
      ...run(4, "success", newer),
      workflows: run(4, "success", newer).workflows.slice(0, 1),
    },
  ];
  const isAncestor = vi.fn<AncestorChecker>(async () => true);
  expect(await inspect(unregisteredLater, false, isAncestor)).toMatchObject({
    kind: "merged",
    mainPipeline: { status: "failed", id: 3 },
  });
  expect(isAncestor).not.toHaveBeenCalled();
});

test("bounded historical backfill clears covered failed batches and trains while preserving uncovered ones", async () => {
  const workerEnv = {
    OPS_HUB_URL: "https://hub.invalid",
    MERGE_WORKER_TOKEN: "fixture-worker",
    MERGE_WOODPECKER_TOKEN: "fixture-ci",
    MERGE_GITHUB_APP_ID: "123",
    MERGE_GITHUB_APP_INSTALLATION_ID: "456",
    MERGE_GITHUB_APP_PRIVATE_KEY: "fixture-key",
  };
  const greenCommit = "9".repeat(40);
  const divergedCommit = "8".repeat(40);
  const makeMergedFailed = (
    index: number,
    commit: string,
    pipelineId: number,
  ): MergeStatus => ({
    id: `MB-${String(index)}`,
    attempt: 1,
    revision: 4,
    mode: "single",
    members: [{ pr: 100 + index, headSha: commit }],
    prepared: null,
    githubRequestId: "req",
    state: "merged",
    needsAction: true,
    terminal: true,
    reason: null,
    commits: [commit],
    mainPipeline: {
      status: "failed",
      id: pipelineId,
      url: url(pipelineId),
      urls: [url(pipelineId)],
      reason: "Exact main push did not finish successfully (failure)",
      duplicateCount: 0,
    },
    queuePosition: null,
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T01:00:00Z",
  });

  // 7 candidates passed in: bounded to MAX_STALE_MAIN_BACKFILL_PER_TICK (5).
  // MB-1, MB-2, MB-3: covered (older pipeline + ahead in GitHub compare).
  // MB-4: diverged in GitHub compare -> NOT cleared.
  // MB-5: failed pipeline #55 >= green pipeline #50 -> skipped without calling GitHub.
  // MB-6, MB-7: beyond the per-tick bound of 5 -> not processed in this tick.
  const batches = [
    makeMergedFailed(1, "1".repeat(40), 10),
    makeMergedFailed(2, "2".repeat(40), 11),
    makeMergedFailed(3, "3".repeat(40), 12),
    makeMergedFailed(4, divergedCommit, 13),
    makeMergedFailed(5, "5".repeat(40), 55),
    makeMergedFailed(6, "6".repeat(40), 14),
    makeMergedFailed(7, "7".repeat(40), 15),
  ];

  const postedIds: string[] = [];
  const githubCompares: string[] = [];
  const woodpeckerCalls: string[] = [];
  const mint = vi.fn(async () => ({
    token: "ghs_read",
    expiresAt: new Date(Date.now() + 60_000),
  }));
  const request = vi.fn(async (endpoint: string, init: RequestInit) => {
    if (endpoint.startsWith("https://woodpecker.sjer.red/")) {
      woodpeckerCalls.push(endpoint);
      if (endpoint.includes("?")) {
        return Response.json([run(50, "success", greenCommit)]);
      }
      return Response.json(run(50, "success", greenCommit));
    }
    if (endpoint.startsWith("https://api.github.com/repos/")) {
      githubCompares.push(endpoint);
      if (endpoint.includes(`${divergedCommit}...${greenCommit}`)) {
        return Response.json({ status: "diverged", behind_by: 1 });
      }
      return Response.json({ status: "ahead", behind_by: 0 });
    }
    if (endpoint.endsWith("/api/merge/internal/v1/covered-main")) {
      const raw = typeof init.body === "string" ? init.body : "";
      const payload = MergeMainCoverageRequestSchema.parse(JSON.parse(raw));
      postedIds.push(payload.id);
      expect(payload.coveredBy).toEqual({
        id: 50,
        url: url(50),
        commit: greenCommit,
      });
      return Response.json({ ok: true });
    }
    throw new Error(`Unexpected endpoint: ${endpoint}`);
  });

  expect(MAX_STALE_MAIN_BACKFILL_PER_TICK).toBe(5);
  const cleared = await backfillCoveredMainProofs(batches, workerEnv, {
    env: workerEnv,
    signal: base.signal,
    request,
    mint,
  });
  expect(cleared).toEqual(["MB-1", "MB-2", "MB-3"]);
  expect(postedIds).toEqual(["MB-1", "MB-2", "MB-3"]);
  // Shared ONE Woodpecker list + ONE detail read across all candidates.
  expect(woodpeckerCalls).toHaveLength(2);
  // Only checked GitHub for MB-1..MB-4 (MB-5 skipped by pipeline ID; MB-6..7 outside bound).
  expect(githubCompares).toHaveLength(4);
  expect(mint).toHaveBeenCalledTimes(1);

  // Train backfill clears covered failed train once via /train/covered-main.
  const trainPosted: string[] = [];
  const train: MergeTrainStatus = {
    id: "MT-9",
    attempt: 1,
    revision: 4,
    flakeRetries: 0,
    state: "merged",
    baseSha: previous,
    branchName: "merge-train/MT-9-a1",
    trainSha: tip,
    parentTrainId: null,
    members: [
      {
        batchId: "MB-1",
        members: [{ pr: 101, headSha: tip }],
        status: "landed",
        expectedTreeSha: tip,
        githubRequestId: "req",
        landedCommits: [tip],
      },
    ],
    mainPipeline: {
      status: "failed",
      id: 10,
      url: url(10),
      urls: [url(10)],
      reason: "Exact main push did not finish successfully (failure)",
      duplicateCount: 0,
    },
    reason: null,
    terminal: true,
    needsAction: true,
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T01:00:00Z",
  };
  const trainCleared = await backfillCoveredTrainMainProofs(
    [train],
    workerEnv,
    {
      env: workerEnv,
      signal: base.signal,
      isAncestor: async (anc, desc) => anc === tip && desc === greenCommit,
      request: async (endpoint, init) => {
        if (endpoint.startsWith("https://woodpecker.sjer.red/")) {
          return endpoint.includes("?")
            ? Response.json([run(50, "success", greenCommit)])
            : Response.json(run(50, "success", greenCommit));
        }
        if (endpoint.endsWith("/api/merge/internal/v1/train/covered-main")) {
          const raw = typeof init.body === "string" ? init.body : "";
          const body = MergeTrainMainCoverageRequestSchema.parse(
            JSON.parse(raw),
          );
          trainPosted.push(body.id);
          return Response.json({ ok: true });
        }
        throw new Error(`Unexpected train endpoint: ${endpoint}`);
      },
    },
  );
  expect(trainCleared).toEqual(["MT-9"]);
  expect(trainPosted).toEqual(["MT-9"]);

  // createGitHubAncestorChecker caches identical comparisons and fails closed on HTTP 404.
  let compareCount = 0;
  const checker = createGitHubAncestorChecker(workerEnv, {
    mint,
    request: async (endpoint) => {
      compareCount += 1;
      return endpoint.includes(divergedCommit)
        ? new Response(null, { status: 404 })
        : Response.json({ status: "ahead", behind_by: 0 });
    },
  });
  expect(await checker(tip, greenCommit, base.signal)).toBe(true);
  expect(await checker(tip, greenCommit, base.signal)).toBe(true);
  expect(compareCount).toBe(1);
  expect(await checker(divergedCommit, greenCommit, base.signal)).toBe(false);
});
