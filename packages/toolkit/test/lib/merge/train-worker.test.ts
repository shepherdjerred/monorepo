import type { MergeTrainWork } from "@shepherdjerred/ops-model/merge-train.ts";
import { describe, expect, test, vi } from "vitest";
import { REPOSITORY } from "#lib/ci/github.ts";
import { z } from "zod";
import { runMergeWork } from "#lib/merge/adapter.ts";
import { commitPath, comparisonPath } from "#lib/merge/preflight.ts";
import { pullPath } from "#lib/git-spice/merge-stack.ts";
import { runMergeTrainWork } from "#lib/merge/train-worker.ts";
import type { TrainLandIO } from "#lib/merge/train-land.ts";
import { CI_BASE, CI_HEAD } from "#test/lib/ci/fixtures.ts";
import { candidate, FIRST, LAST, trainOpenPull, UUID } from "./fixtures.ts";

const BASE = "a".repeat(40);
const NEW_BASE = "b".repeat(40);
const HEAD1 = "1".repeat(40);
const HEAD2 = "2".repeat(40);
const HEAD3 = "3".repeat(40);
const TREE1 = "4".repeat(40);
const TREE2 = "5".repeat(40);
const MERGE1 = "6".repeat(40);
const MERGE2 = "7".repeat(40);
const TRAIN_SHA = "8".repeat(40);
const LANDED1 = "9".repeat(40);
const LANDED2 = "0".repeat(40);

function trainWork(overrides: Partial<MergeTrainWork> = {}): MergeTrainWork {
  return {
    id: "MT-7",
    attempt: 1,
    revision: 2,
    kind: "assemble",
    baseSha: BASE,
    branchName: null,
    trainSha: null,
    members: [
      {
        batchId: "MB-1",
        members: [{ pr: 101, headSha: HEAD1 }],
        status: "included",
        expectedTreeSha: null,
        githubRequestId: null,
        landedCommits: [],
      },
      {
        batchId: "MB-2",
        members: [{ pr: 102, headSha: HEAD2 }],
        status: "included",
        expectedTreeSha: null,
        githubRequestId: null,
        landedCommits: [],
      },
      {
        batchId: "MB-3",
        members: [{ pr: 103, headSha: HEAD3 }],
        status: "included",
        expectedTreeSha: null,
        githubRequestId: null,
        landedCommits: [],
      },
    ],
    ...overrides,
  };
}

function openPull(
  pr: number,
  headSha: string,
  mergeable: boolean | null = true,
) {
  return trainOpenPull(pr, headSha, BASE, mergeable);
}

function makeTrainIO(overrides: Partial<TrainLandIO> = {}): {
  io: TrainLandIO;
  deleted: string[];
  merges: string[];
} {
  const deleted: string[] = [];
  const merges: string[] = [];
  const pulls = new Map<string, unknown>([
    [pullPath(101), openPull(101, HEAD1, true)],
    [pullPath(102), openPull(102, HEAD2, false)],
    [pullPath(103), openPull(103, HEAD3, true)],
  ]);
  const io: TrainLandIO = {
    main: vi.fn(async () => BASE),
    mainStatus: vi.fn(async () => ({
      headSha: BASE,
      latest: null,
      lastVerdict: null,
      state: "green" as const,
      url: null,
    })),
    mergeCommit: vi.fn(async () => null),
    trainPipeline: vi.fn(async () => null),
    read: vi.fn(async (path: string) => {
      const value = pulls.get(path);
      if (value === undefined) throw new Error("Unexpected read " + path);
      return value;
    }),
    send: vi.fn(async (path: string, init) => {
      if (init.method === "DELETE") {
        deleted.push(path);
        return new Response(null, { status: 204 });
      }
      if (path.endsWith("/git/refs") && init.method === "POST") {
        return Response.json({}, { status: 201 });
      }
      if (init.method === "PATCH" && path.includes("/merge-train-staging/")) {
        const ref = z
          .object({ sha: z.string() })
          .parse(JSON.parse(init.body ?? "{}"));
        return Response.json({ object: { sha: ref.sha } });
      }
      if (path.endsWith("/merges") && init.method === "POST") {
        const parsed = z
          .object({ head: z.string().optional() })
          .parse(JSON.parse(init.body ?? "{}"));
        merges.push(parsed.head ?? "");
        if (parsed.head === HEAD2) {
          return Response.json({ message: "Merge conflict" }, { status: 409 });
        }
        return Response.json(
          {
            sha: parsed.head === HEAD1 ? MERGE1 : MERGE2,
            commit: {
              tree: { sha: parsed.head === HEAD1 ? TREE1 : TREE2 },
            },
          },
          { status: 201 },
        );
      }
      if (path.endsWith("/git/commits") && init.method === "POST") {
        return Response.json({ sha: TRAIN_SHA }, { status: 201 });
      }
      return Response.json({}, { status: 200 });
    }),
    put: vi.fn(async () => Response.json({}, { status: 202 })),
    record: vi.fn(async () => true),
    sleep: () => Promise.resolve(),
    ...overrides,
  };
  return { io, deleted, merges };
}

function recordMergedPr(
  routes: Map<string, unknown>,
  entry: {
    pr: number;
    head: string;
    mergedSha: string;
    treeSha: string;
    parentSha: string;
    asyncUuid?: string;
    directRest?: boolean;
  },
): Response {
  routes.set(pullPath(entry.pr), {
    ...openPull(entry.pr, entry.head),
    merged: true,
    state: "closed",
    merge_commit_sha: entry.mergedSha,
  });
  routes.set(commitPath(entry.mergedSha), {
    sha: entry.mergedSha,
    tree: { sha: entry.treeSha },
    parents: [{ sha: entry.parentSha }],
  });
  if (entry.directRest === true) {
    return Response.json(
      { sha: entry.mergedSha, merged: true, message: "Merged" },
      { status: 200 },
    );
  }
  if (entry.asyncUuid !== undefined) {
    routes.set(`${pullPath(entry.pr)}/merge-async/${entry.asyncUuid}`, {
      status: "merged",
      details: { sha: entry.mergedSha },
    });
    return Response.json(
      {
        status: "pending",
        details: {
          uuid: entry.asyncUuid,
          merge_method: "squash",
          merge_action: "direct_merge",
          expected_head_sha: entry.head,
          bypass_rules: true,
        },
      },
      { status: 202 },
    );
  }
  return Response.json(
    { status: "merged", details: { sha: entry.mergedSha } },
    { status: 200 },
  );
}

test("leaves out a PR that went back to draft without merging it", async () => {
  const { io, merges } = makeTrainIO();
  const { read } = io;
  const outcome = await runMergeTrainWork(trainWork(), {
    ...io,
    read: async (path) =>
      path === pullPath(103)
        ? { ...openPull(103, HEAD3), draft: true }
        : read(path),
  });
  expect(outcome).toMatchObject({
    kind: "assembled",
    included: [{ batchId: "MB-1" }],
    evicted: [
      { batchId: "MB-2" },
      {
        batchId: "MB-3",
        pr: 103,
        reason: "PR #103 is a draft again. Mark it ready, then retry.",
      },
    ],
  });
  expect(merges).toEqual([HEAD1, HEAD2, HEAD2]);
});

describe("merge train worker", () => {
  test("assembles clean PRs via GitHub API, evicts only 409 conflict PR, and deletes staging ref", async () => {
    const { io, deleted, merges } = makeTrainIO();
    const outcome = await runMergeTrainWork(trainWork(), io);
    expect(outcome).toEqual({
      kind: "assembled",
      baseSha: BASE,
      branchName: "merge-train/MT-7-a1",
      trainSha: TRAIN_SHA,
      included: [
        { batchId: "MB-1", expectedTreeSha: TREE1 },
        { batchId: "MB-3", expectedTreeSha: TREE2 },
      ],
      evicted: [
        {
          batchId: "MB-2",
          pr: 102,
          reason: expect.stringContaining("merge conflict"),
        },
      ],
    });
    expect(merges).toEqual([HEAD1, HEAD2, HEAD2, HEAD3]);
    expect(deleted).toContain(
      "/repos/shepherdjerred/monorepo/git/refs/heads/merge-train-staging/MT-7-a1",
    );
  });

  test("verifyTrain detects verified, ci-failed, and stale-base cleanly", async () => {
    const work = trainWork({
      kind: "verify",
      branchName: "merge-train/MT-7-a1",
      trainSha: TRAIN_SHA,
    });
    const { io } = makeTrainIO({
      trainPipeline: vi.fn(async () => ({
        url: "https://woodpecker.sjer.red/repos/1/pipeline/900",
        pipeline: {
          number: 900,
          commit: TRAIN_SHA,
          status: "success",
          started: 1000,
          finished: 1600,
          workflows: [
            { name: "verify", state: "success" },
            { name: "ci-complete", state: "success" },
          ],
        },
      })),
    });
    expect(await runMergeTrainWork(work, io)).toMatchObject({
      kind: "verified",
      pipelineUrl: "https://woodpecker.sjer.red/repos/1/pipeline/900",
    });

    const cancelTrainPipeline = vi.fn(() => Promise.resolve());
    const stale = makeTrainIO({
      main: vi.fn(async () => NEW_BASE),
      cancelTrainPipeline,
    });
    expect(await runMergeTrainWork(work, stale.io)).toMatchObject({
      kind: "stale-base",
      newBaseSha: NEW_BASE,
    });
    expect(cancelTrainPipeline).toHaveBeenCalledWith(
      "merge-train/MT-7-a1",
      TRAIN_SHA,
    );

    const compiling = makeTrainIO({
      trainPipeline: vi.fn(async () => ({
        url: "https://woodpecker.sjer.red/repos/1/pipeline/902",
        pipeline: {
          number: 902,
          commit: TRAIN_SHA,
          status: "created",
          workflows: [],
        },
      })),
    });
    expect(await runMergeTrainWork(work, compiling.io)).toEqual({
      kind: "pending",
      reason: "Running combined Merge Train CI (#902)",
      pipelineUrl: "https://woodpecker.sjer.red/repos/1/pipeline/902",
    });
  });

  test("Mode B2 landTrain merges verified PRs sequentially, verifies expectedTreeSha, and holds on pending main", async () => {
    const work = trainWork({
      kind: "land",
      branchName: "merge-train/MT-7-a1",
      trainSha: TRAIN_SHA,
      members: [
        {
          batchId: "MB-1",
          members: [{ pr: 101, headSha: HEAD1 }],
          status: "included",
          expectedTreeSha: TREE1,
          githubRequestId: null,
          landedCommits: [],
        },
        {
          batchId: "MB-3",
          members: [{ pr: 103, headSha: HEAD3 }],
          status: "included",
          expectedTreeSha: TREE2,
          githubRequestId: null,
          landedCommits: [],
        },
      ],
    });
    const pendingMain = makeTrainIO({
      mainStatus: vi.fn(async () => ({
        headSha: BASE,
        latest: null,
        lastVerdict: null,
        state: "pending" as const,
        url: null,
      })),
    });
    expect(await runMergeTrainWork(work, pendingMain.io)).toMatchObject({
      kind: "pending",
    });
    expect(pendingMain.io.put).not.toHaveBeenCalled();

    const routes = new Map<string, unknown>([
      [pullPath(101), openPull(101, HEAD1)],
      [pullPath(103), openPull(103, HEAD3)],
    ]);
    const put = vi.fn(async (path: string) => {
      if (path === `${pullPath(101)}/merge-async`) {
        return recordMergedPr(routes, {
          pr: 101,
          head: HEAD1,
          mergedSha: LANDED1,
          treeSha: TREE1,
          parentSha: BASE,
          asyncUuid: UUID,
        });
      }
      return recordMergedPr(routes, {
        pr: 103,
        head: HEAD3,
        mergedSha: LANDED2,
        treeSha: TREE2,
        parentSha: LANDED1,
      });
    });
    const { io, deleted } = makeTrainIO({
      put,
      read: vi.fn(async (path: string) => {
        const value = routes.get(path);
        if (value === undefined) throw new Error("Unexpected read " + path);
        return value;
      }),
    });
    const landed = await runMergeTrainWork(work, io);
    expect(landed).toMatchObject({
      kind: "landed",
      memberResults: [
        {
          batchId: "MB-1",
          status: "landed",
          commits: [LANDED1],
          githubRequestId: UUID,
        },
        {
          batchId: "MB-3",
          status: "landed",
          commits: [LANDED2],
          githubRequestId: null,
        },
      ],
    });
    expect(deleted).toContain(
      "/repos/shepherdjerred/monorepo/git/refs/heads/merge-train/MT-7-a1",
    );
  });

  test("preflight trainMode admits behind-main PRs as needs-train instead of stale_base", async () => {
    const { io, work, routes } = candidate();
    routes.set(comparisonPath(CI_BASE, CI_HEAD), {
      status: "diverged",
      base_commit: { sha: CI_BASE },
      merge_base_commit: { sha: LAST },
    });
    const outcome = await runMergeWork(
      { ...work, kind: "prepare", prepared: null, trainMode: true },
      io,
    );
    expect(outcome).toMatchObject({
      kind: "needs-train",
      baseSha: CI_BASE,
    });
    expect(FIRST).toHaveLength(40);
  });
});

function setupTrainFirst(stack = false) {
  const fixture = candidate(stack);
  for (const snap of [fixture.first, fixture.second]) {
    snap.pipeline = null;
    snap.pipelineUrl = null;
    snap.rules.checks = [
      { name: "ci/merge-conflict", appId: null },
      { name: "ci/code-review", appId: null },
    ];
    snap.checks = [
      { name: "ci/merge-conflict", state: "pass", url: null, appId: null },
      { name: "ci/code-review", state: "pass", url: null, appId: null },
    ];
  }
  return fixture;
}

describe("merge-train-first preflight", () => {
  test("checks the whole stack again when main advances between members", async () => {
    const stack = setupTrainFirst(true);
    const work = {
      ...stack.work,
      kind: "prepare" as const,
      prepared: null,
      trainFirst: true,
    };
    stack.second.main = { ...stack.second.main, headSha: LAST };
    expect(await runMergeWork(work, stack.io)).toMatchObject({
      kind: "pending",
      affectedPr: 100,
    });
    stack.second.main = { ...stack.second.main, headSha: CI_BASE };
    expect(await runMergeWork(work, stack.io)).toMatchObject({
      kind: "needs-train",
      baseSha: CI_BASE,
    });
  });

  test("admits without standalone PR pipeline and enforces review, opt-in failures, red main recovery, and stack linearity", async () => {
    const clean = setupTrainFirst();
    expect(
      await runMergeWork(
        { ...clean.work, kind: "prepare", prepared: null, trainFirst: true },
        clean.io,
      ),
    ).toMatchObject({ kind: "needs-train", baseSha: CI_BASE });

    const pendingReview = setupTrainFirst();
    pendingReview.first.checks[1] = {
      name: "ci/code-review",
      state: "pending",
      url: null,
      appId: null,
    };
    expect(
      await runMergeWork(
        {
          ...pendingReview.work,
          kind: "prepare",
          prepared: null,
          trainFirst: true,
        },
        pendingReview.io,
      ),
    ).toMatchObject({ kind: "pending" });

    const failedOptIn = setupTrainFirst();
    failedOptIn.first.pipeline = {
      number: 77,
      commit: CI_HEAD,
      status: "failure",
      event: "pull_request",
      ref: "refs/pull/99/merge",
      workflows: [{ name: "verify", state: "failure" }],
    };
    expect(
      await runMergeWork(
        {
          ...failedOptIn.work,
          kind: "prepare",
          prepared: null,
          trainFirst: true,
        },
        failedOptIn.io,
      ),
    ).toMatchObject({ kind: "needs-action", affectedPr: 99 });

    const redMain = setupTrainFirst();
    redMain.first.main.state = "red";
    expect(
      await runMergeWork(
        { ...redMain.work, kind: "prepare", prepared: null, trainFirst: true },
        redMain.io,
      ),
    ).toMatchObject({ kind: "pending" });
    expect(
      await runMergeWork(
        {
          ...redMain.work,
          kind: "prepare",
          prepared: null,
          trainFirst: true,
          recovery: {
            incidentId: "INC-216",
            pr: 99,
            headSha: CI_HEAD,
            baseSha: null,
          },
        },
        redMain.io,
      ),
    ).toMatchObject({ kind: "needs-train", baseSha: CI_BASE });

    const stackBehindMain = setupTrainFirst(true);
    stackBehindMain.routes.set(comparisonPath(CI_BASE, CI_HEAD), {
      status: "diverged",
      base_commit: { sha: CI_BASE },
      merge_base_commit: { sha: LAST },
    });
    expect(
      await runMergeWork(
        {
          ...stackBehindMain.work,
          kind: "prepare",
          prepared: null,
          trainFirst: true,
        },
        stackBehindMain.io,
      ),
    ).toMatchObject({ kind: "needs-train", baseSha: CI_BASE });

    stackBehindMain.routes.set(
      comparisonPath(CI_HEAD, stackBehindMain.second.pr.head.sha),
      {
        status: "diverged",
        base_commit: { sha: CI_HEAD },
        merge_base_commit: { sha: LAST },
      },
    );
    expect(
      await runMergeWork(
        {
          ...stackBehindMain.work,
          kind: "prepare",
          prepared: null,
          trainFirst: true,
        },
        stackBehindMain.io,
      ),
    ).toMatchObject({ kind: "needs-action", affectedPr: 100 });
  });
});

describe("merge train red-main guards and recovery", () => {
  test("verifyTrain holds verification on red main instead of bisecting ordinary trains, while recovery trains still report ci-failed", async () => {
    const failedPipeline = {
      url: "https://woodpecker.sjer.red/repos/1/pipeline/901",
      pipeline: {
        number: 901,
        commit: TRAIN_SHA,
        status: "failure",
        started: 1000,
        finished: 1400,
        workflows: [{ name: "verify", state: "failure" }],
      },
    };
    const baseVerify = trainWork({
      kind: "verify",
      branchName: "merge-train/MT-7-a1",
      trainSha: TRAIN_SHA,
    });
    const redMain = makeTrainIO({
      trainPipeline: vi.fn(async () => failedPipeline),
      mainStatus: vi.fn(async () => ({
        headSha: BASE,
        latest: null,
        lastVerdict: null,
        state: "red" as const,
        url: null,
      })),
    });
    expect(await runMergeTrainWork(baseVerify, redMain.io)).toEqual({
      kind: "pending",
      reason:
        "Main is red; holding train verification instead of bisecting clean PRs.",
      pipelineUrl: failedPipeline.url,
    });

    expect(
      await runMergeTrainWork(
        { ...baseVerify, incidentId: "INC-216" },
        redMain.io,
      ),
    ).toMatchObject({
      kind: "ci-failed",
      pipelineUrl: failedPipeline.url,
    });
  });

  test("landTrain allows recovery train landing on red main when baseSha matches, and rejects ordinary trains or stale base", async () => {
    const singleMemberWork = trainWork({
      kind: "land",
      branchName: "merge-train/MT-7-a1",
      trainSha: TRAIN_SHA,
      members: [
        {
          batchId: "MB-1",
          members: [{ pr: 101, headSha: HEAD1 }],
          status: "included",
          expectedTreeSha: TREE1,
          githubRequestId: null,
          landedCommits: [],
        },
      ],
    });
    const routes = new Map<string, unknown>([
      [pullPath(101), openPull(101, HEAD1)],
    ]);
    const makeRedLandIO = (headSha = BASE) =>
      makeTrainIO({
        mainStatus: vi.fn(async () => ({
          headSha,
          latest: null,
          lastVerdict: null,
          state: "red" as const,
          url: null,
        })),
        read: vi.fn(async (path: string) => {
          const value = routes.get(path);
          if (value === undefined) throw new Error("Unexpected read " + path);
          return value;
        }),
        put: vi.fn(async () => {
          routes.set(pullPath(101), {
            ...openPull(101, HEAD1),
            merged: true,
            state: "closed",
            merge_commit_sha: LANDED1,
          });
          routes.set(commitPath(LANDED1), {
            sha: LANDED1,
            tree: { sha: TREE1 },
            parents: [{ sha: BASE }],
          });
          return Response.json(
            { status: "merged", details: { sha: LANDED1 } },
            { status: 200 },
          );
        }),
      });

    const ordinary = makeRedLandIO();
    expect(
      await runMergeTrainWork(singleMemberWork, ordinary.io),
    ).toMatchObject({ kind: "pending" });
    expect(ordinary.io.put).not.toHaveBeenCalled();

    const staleRecovery = makeRedLandIO(NEW_BASE);
    expect(
      await runMergeTrainWork(
        { ...singleMemberWork, incidentId: "INC-216" },
        staleRecovery.io,
      ),
    ).toMatchObject({ kind: "stale-base", newBaseSha: NEW_BASE });
    expect(staleRecovery.deleted).toContain(
      "/repos/shepherdjerred/monorepo/git/refs/heads/merge-train/MT-7-a1",
    );

    const recovery = makeRedLandIO(BASE);
    expect(
      await runMergeTrainWork(
        { ...singleMemberWork, incidentId: "INC-216" },
        recovery.io,
      ),
    ).toMatchObject({
      kind: "landed",
      memberResults: [
        { batchId: "MB-1", status: "landed", commits: [LANDED1] },
      ],
    });
  });
});

const stackedPull = (pr: number, headSha: string, ref: string) => ({
  ...openPull(pr, headSha),
  base: { ...openPull(pr, headSha).base, ref },
  stack: { number: 80 },
});

describe("merge train atomic stack native merge-async landing (AI-2018)", () => {
  test("lands multi-PR stacks atomically via PUT /pulls/{top}/merge-async without bypass_rules and surfaces details.message on 400", async () => {
    const stackWork = trainWork({
      kind: "land",
      branchName: "merge-train/MT-7-a1",
      trainSha: TRAIN_SHA,
      members: [
        {
          batchId: "MB-10",
          members: [
            { pr: 101, headSha: HEAD1 },
            { pr: 102, headSha: HEAD2 },
          ],
          status: "included",
          expectedTreeSha: TREE2,
          githubRequestId: null,
          landedCommits: [],
        },
      ],
    });
    const rows = [
      stackedPull(101, HEAD1, "main"),
      stackedPull(102, HEAD2, "feat-101"),
    ];
    const stackRoutes = () =>
      new Map<string, unknown>([
        ...rows.map((pull) => [pullPath(pull.number), pull] as const),
        [`/repos/${REPOSITORY}/stacks/80`, { number: 80, pull_requests: rows }],
      ]);
    const routes = stackRoutes();
    const sentBodies: { path: string; body: unknown }[] = [];
    const put = vi.fn(async (path: string, body: string) => {
      sentBodies.push({ path, body: JSON.parse(body) });
      // GitHub's native stack merge lands PR #101 then PR #102 atomically.
      recordMergedPr(routes, {
        pr: 101,
        head: HEAD1,
        mergedSha: LANDED1,
        treeSha: TREE1,
        parentSha: BASE,
      });
      return recordMergedPr(routes, {
        pr: 102,
        head: HEAD2,
        mergedSha: LANDED2,
        treeSha: TREE2,
        parentSha: LANDED1,
        asyncUuid: "22222222-2222-4222-8222-222222222222",
      });
    });
    const read = vi.fn(async (path: string) => {
      const value = routes.get(path);
      if (value === undefined) throw new Error("Unexpected read " + path);
      return value;
    });
    const { io } = makeTrainIO({ put, read });
    const result = await runMergeTrainWork(stackWork, io);
    expect(result).toMatchObject({
      kind: "landed",
      memberResults: [
        {
          batchId: "MB-10",
          status: "landed",
          commits: [LANDED1, LANDED2],
        },
      ],
    });
    expect(sentBodies).toEqual([
      {
        path: `${pullPath(102)}/merge-async`,
        body: {
          sha: HEAD2,
          merge_method: "squash",
          merge_action: "direct_merge",
        },
      },
    ]);

    // Surfaces details.message cleanly when GitHub declines with HTTP 400.
    const declinedPut = vi.fn(async () =>
      Response.json(
        {
          status: "failed",
          details: { message: "Stack cannot be merged right now." },
        },
        { status: 400 },
      ),
    );
    const declined = makeTrainIO({
      put: declinedPut,
      read: async (path) => stackRoutes().get(path),
    });
    expect(await runMergeTrainWork(stackWork, declined.io)).toMatchObject({
      kind: "landed",
      memberResults: [
        {
          batchId: "MB-10",
          status: "needs_action",
          reason: expect.stringContaining("Stack cannot be merged right now."),
        },
      ],
    });
    expect(declinedPut).toHaveBeenCalledTimes(1);
  });
});

function makePendingMainStatus(
  workflows: { name: string; state: string; started?: number }[],
  commit = BASE,
) {
  return {
    headSha: BASE,
    latest: {
      number: 999,
      commit,
      status: "running",
      workflows,
    },
    lastVerdict: {
      number: 998,
      commit: NEW_BASE,
      status: "success",
      workflows: [{ name: "verify", state: "success" }],
    },
    state: "pending" as const,
    url: "https://woodpecker.sjer.red/repos/1/pipeline/999",
  };
}

describe("merge train verification-only main landing gate", () => {
  const singleWork = trainWork({
    kind: "land",
    branchName: "merge-train/MT-7-a1",
    trainSha: TRAIN_SHA,
    members: [
      {
        batchId: "MB-1",
        members: [{ pr: 101, headSha: HEAD1 }],
        status: "included",
        expectedTreeSha: TREE1,
        githubRequestId: null,
        landedCommits: [],
      },
    ],
  });

  test("lands immediately when main verification workflows pass and publication is running", async () => {
    const routes = new Map<string, unknown>([
      [pullPath(101), openPull(101, HEAD1)],
    ]);
    const put = vi.fn(async () =>
      recordMergedPr(routes, {
        pr: 101,
        head: HEAD1,
        mergedSha: LANDED1,
        treeSha: TREE1,
        parentSha: BASE,
      }),
    );
    const { io } = makeTrainIO({
      mainStatus: vi.fn(async () =>
        makePendingMainStatus([
          { name: "verify", state: "success" },
          { name: "alert-dashboard-sqlite", state: "success" },
          { name: "docker-e2e", state: "success" },
          { name: "playwright-e2e", state: "success" },
          { name: "playwright-media-e2e", state: "success" },
          { name: "resume-build", state: "success" },
          { name: "catalog-reconcile", state: "success" },
          { name: "images", state: "running", started: 1000 },
          { name: "sites", state: "pending" },
          { name: "delivery-publish", state: "pending" },
        ]),
      ),
      put,
      read: vi.fn(async (path: string) => {
        const value = routes.get(path);
        if (value === undefined) throw new Error("Unexpected read " + path);
        return value;
      }),
    });

    expect(await runMergeTrainWork(singleWork, io)).toMatchObject({
      kind: "landed",
      memberResults: [
        { batchId: "MB-1", status: "landed", commits: [LANDED1] },
      ],
    });
    expect(put).toHaveBeenCalledTimes(1);
  });

  test("holds landing while verify or any non-publication workflow is still pending, before publication starts, or on commit mismatch/failure", async () => {
    const cases: {
      label: string;
      workflows: { name: string; state: string; started?: number }[];
      commit?: string;
    }[] = [
      {
        label: "verify still running",
        workflows: [
          { name: "verify", state: "running" },
          { name: "images", state: "pending" },
        ],
      },
      {
        label: "playwright-e2e still running",
        workflows: [
          { name: "verify", state: "success" },
          { name: "playwright-e2e", state: "running" },
          { name: "images", state: "running", started: 1000 },
        ],
      },
      {
        label: "publication handoff not started yet",
        workflows: [
          { name: "verify", state: "success" },
          { name: "images", state: "pending" },
          { name: "delivery-publish", state: "pending" },
        ],
      },
      {
        label: "publication workflow failed",
        workflows: [
          { name: "verify", state: "success" },
          { name: "images", state: "failure" },
        ],
      },
      {
        label: "latest pipeline commit lags headSha",
        workflows: [
          { name: "verify", state: "success" },
          { name: "images", state: "running", started: 1000 },
        ],
        commit: NEW_BASE,
      },
    ];

    for (const testCase of cases) {
      const { io } = makeTrainIO({
        mainStatus: vi.fn(async () =>
          makePendingMainStatus(testCase.workflows, testCase.commit),
        ),
      });
      const result = await runMergeTrainWork(singleWork, io);
      expect(result, testCase.label).toMatchObject({ kind: "pending" });
      expect(result, testCase.label).not.toHaveProperty("landingGate");
      expect(io.put, testCase.label).not.toHaveBeenCalled();
    }
  });

  test("reports only workflows holding the main gate, with their observed clocks", async () => {
    const active = { name: "playwright-e2e", state: "running", started: 60 };
    const main = makePendingMainStatus([
      { name: "verify", state: "success" },
      active,
      { name: "images", state: "pending" },
    ]);
    const { io } = makeTrainIO({ mainStatus: async () => main });
    const result = await runMergeTrainWork(
      { ...singleWork, evidenceEnabled: true },
      io,
    );
    expect(result).toMatchObject({
      kind: "pending",
      landingGate: {
        blocker: "verification",
        headSha: BASE,
        pipelineUrl: main.url,
        workflows: [
          {
            name: active.name,
            state: active.state,
            startedAt: "1970-01-01T00:01:00.000Z",
          },
        ],
      },
    });
    expect(io.put).not.toHaveBeenCalled();
  });
});

describe("verifyTrain transient infra-error retry", () => {
  const verifyWork = trainWork({
    kind: "verify",
    branchName: "merge-train/MT-7-a1",
    trainSha: TRAIN_SHA,
  });

  test("re-assembles instead of bisecting on workflow-less error or pre-failure kill before attempt 3", async () => {
    for (const status of ["error", "killed", "canceled"] as const) {
      const cancelTrainPipeline = vi.fn(() => Promise.resolve());
      const { io } = makeTrainIO({
        cancelTrainPipeline,
        trainPipeline: vi.fn(async () => ({
          url: "https://woodpecker.sjer.red/repos/1/pipeline/903",
          pipeline: {
            number: 903,
            commit: TRAIN_SHA,
            status,
            workflows: [],
          },
        })),
      });
      expect(await runMergeTrainWork(verifyWork, io), status).toMatchObject({
        kind: "stale-base",
        newBaseSha: BASE,
        reason: expect.stringContaining(`transient status ${status}`),
      });
      expect(cancelTrainPipeline).toHaveBeenCalledWith(
        "merge-train/MT-7-a1",
        TRAIN_SHA,
      );
    }
  });

  test("falls through to ci-failed once attempt cap is reached or a workflow already failed", async () => {
    const exhausted = makeTrainIO({
      trainPipeline: vi.fn(async () => ({
        url: "https://woodpecker.sjer.red/repos/1/pipeline/904",
        pipeline: {
          number: 904,
          commit: TRAIN_SHA,
          status: "error",
          workflows: [],
        },
      })),
    });
    expect(
      await runMergeTrainWork(
        trainWork({
          kind: "verify",
          attempt: 3,
          branchName: "merge-train/MT-7-a3",
          trainSha: TRAIN_SHA,
        }),
        exhausted.io,
      ),
    ).toMatchObject({
      kind: "ci-failed",
      pipelineUrl: "https://woodpecker.sjer.red/repos/1/pipeline/904",
    });

    const killedAfterFailure = makeTrainIO({
      trainPipeline: vi.fn(async () => ({
        url: "https://woodpecker.sjer.red/repos/1/pipeline/905",
        pipeline: {
          number: 905,
          commit: TRAIN_SHA,
          status: "killed",
          workflows: [{ name: "verify", state: "failure" }],
        },
      })),
    });
    expect(
      await runMergeTrainWork(verifyWork, killedAfterFailure.io),
    ).toMatchObject({
      kind: "ci-failed",
      pipelineUrl: "https://woodpecker.sjer.red/repos/1/pipeline/905",
    });
    expect(killedAfterFailure.deleted).toContain(
      "/repos/shepherdjerred/monorepo/git/refs/heads/merge-train/MT-7-a1",
    );
    expect(exhausted.deleted).toContain(
      "/repos/shepherdjerred/monorepo/git/refs/heads/merge-train/MT-7-a3",
    );
  });

  test("fails early, cancels remaining workflows, and best-effort deletes branch when a running train already has a failed workflow", async () => {
    const cancelTrainPipeline = vi.fn(() => Promise.resolve());
    const { io, deleted } = makeTrainIO({
      cancelTrainPipeline,
      trainPipeline: vi.fn(async () => ({
        url: "https://woodpecker.sjer.red/repos/1/pipeline/906",
        pipeline: {
          number: 906,
          commit: TRAIN_SHA,
          status: "running",
          workflows: [
            { name: "verify", state: "failure" },
            { name: "scout-design-audit-app", state: "running" },
          ],
        },
      })),
    });
    expect(await runMergeTrainWork(verifyWork, io)).toMatchObject({
      kind: "ci-failed",
      reason: "Merge Train CI #906 failed early (verify)",
      pipelineUrl: "https://woodpecker.sjer.red/repos/1/pipeline/906",
    });
    expect(cancelTrainPipeline).toHaveBeenCalledWith(
      "merge-train/MT-7-a1",
      TRAIN_SHA,
    );
    expect(deleted).toContain(
      "/repos/shepherdjerred/monorepo/git/refs/heads/merge-train/MT-7-a1",
    );

    // Branch deletion failure is best-effort and never blocks reporting ci-failed.
    const deleteFailure = makeTrainIO({
      send: vi.fn(async () => new Response("server error", { status: 500 })),
      trainPipeline: vi.fn(async () => ({
        url: "https://woodpecker.sjer.red/repos/1/pipeline/908",
        pipeline: {
          number: 908,
          commit: TRAIN_SHA,
          status: "failure",
          workflows: [{ name: "verify", state: "failure" }],
        },
      })),
    });
    expect(await runMergeTrainWork(verifyWork, deleteFailure.io)).toMatchObject(
      {
        kind: "ci-failed",
        pipelineUrl: "https://woodpecker.sjer.red/repos/1/pipeline/908",
      },
    );

    const redCancel = vi.fn(() => Promise.resolve());
    const redMain = makeTrainIO({
      cancelTrainPipeline: redCancel,
      mainStatus: vi.fn(async () => ({
        headSha: BASE,
        latest: null,
        lastVerdict: null,
        state: "red" as const,
        url: null,
      })),
      trainPipeline: vi.fn(async () => ({
        url: "https://woodpecker.sjer.red/repos/1/pipeline/907",
        pipeline: {
          number: 907,
          commit: TRAIN_SHA,
          status: "running",
          workflows: [{ name: "verify", state: "failure" }],
        },
      })),
    });
    expect(await runMergeTrainWork(verifyWork, redMain.io)).toMatchObject({
      kind: "pending",
      reason: expect.stringContaining("Main is red"),
    });
    expect(redCancel).not.toHaveBeenCalled();
  });
});
