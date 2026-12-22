import type { MergeTrainWork } from "@shepherdjerred/ops-model/merge-train.ts";
import { describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { runMergeWork } from "#lib/merge/adapter.ts";
import { commitPath, comparisonPath } from "#lib/merge/preflight.ts";
import { pullPath } from "#lib/git-spice/merge-stack.ts";
import { runMergeTrainWork } from "#lib/merge/train-worker.ts";
import type { TrainLandIO } from "#lib/merge/train-land.ts";
import { CI_BASE, CI_HEAD } from "#test/lib/ci/fixtures.ts";
import { candidate, FIRST, LAST, UUID } from "./fixtures.ts";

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

function openPull(pr: number, headSha: string) {
  return {
    number: pr,
    state: "open",
    merged: false,
    head: {
      ref: `feat-${String(pr)}`,
      sha: headSha,
      repo: { full_name: "shepherdjerred/monorepo" },
    },
    base: {
      ref: "main",
      sha: BASE,
      repo: { full_name: "shepherdjerred/monorepo" },
    },
    merge_commit_sha: null,
    stack: null,
  };
}

function makeTrainIO(overrides: Partial<TrainLandIO> = {}): {
  io: TrainLandIO;
  deleted: string[];
  merges: string[];
} {
  const deleted: string[] = [];
  const merges: string[] = [];
  const pulls = new Map<string, unknown>([
    [pullPath(101), openPull(101, HEAD1)],
    [pullPath(102), openPull(102, HEAD2)],
    [pullPath(103), openPull(103, HEAD3)],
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
    expect(merges).toEqual([HEAD1, HEAD2, HEAD3]);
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

describe("merge train atomic stack bottom-up REST landing (AI-2018)", () => {
  test("lands multi-PR stacks bottom-up via standard REST PUT /merge, retargets child PRs, stops on 403, and returns unknown on partial failure", async () => {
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
    const stackedPull102 = {
      ...openPull(102, HEAD2),
      base: {
        ref: "feat-101",
        sha: HEAD1,
        repo: { full_name: "shepherdjerred/monorepo" },
      },
    };
    const routes = new Map<string, unknown>([
      [pullPath(101), openPull(101, HEAD1)],
      [pullPath(102), stackedPull102],
    ]);
    let pr101Merged = false;
    let pr102Merged = false;
    let pull102ReadsAfterMerge = 0;
    let pr102Attempts = 0;
    const putOrder: string[] = [];
    const patchCalls: string[] = [];
    const put = vi.fn(async (path: string) => {
      putOrder.push(path);
      if (path === `${pullPath(101)}/merge`) {
        pr101Merged = true;
        return recordMergedPr(routes, {
          pr: 101,
          head: HEAD1,
          mergedSha: LANDED1,
          treeSha: TREE1,
          parentSha: BASE,
          directRest: true,
        });
      }
      if (pr102Attempts === 0 && path === `${pullPath(102)}/merge`) {
        pr102Attempts += 1;
        return Response.json(
          { message: "Pull Request is not mergeable" },
          { status: 405 },
        );
      }
      pr102Merged = true;
      return recordMergedPr(routes, {
        pr: 102,
        head: HEAD2,
        mergedSha: LANDED2,
        treeSha: TREE2,
        parentSha: LANDED1,
        directRest: true,
      });
    });
    const send = vi.fn(
      async (path: string, init: { method: string; body?: string }) => {
        if (init.method === "PATCH") {
          patchCalls.push(path);
          if (path === pullPath(102)) {
            routes.set(pullPath(102), openPull(102, HEAD2));
          }
          return Response.json({}, { status: 200 });
        }
        return new Response(null, { status: 204 });
      },
    );
    const read = vi.fn(async (path: string) => {
      if (pr101Merged && !pr102Merged && path === pullPath(102)) {
        pull102ReadsAfterMerge += 1;
      }
      const value = routes.get(path);
      if (value === undefined) throw new Error("Unexpected read " + path);
      return value;
    });
    const { io } = makeTrainIO({ put, read, send });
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
    expect(patchCalls).toEqual([pullPath(102)]);
    expect(pull102ReadsAfterMerge).toBeGreaterThanOrEqual(2);
    expect(putOrder).toEqual([
      `${pullPath(101)}/merge`,
      `${pullPath(102)}/merge`,
      `${pullPath(102)}/merge`,
    ]);

    const forbiddenPut = vi.fn(async () =>
      Response.json({ message: "Forbidden" }, { status: 403 }),
    );
    const forbidden = makeTrainIO({
      put: forbiddenPut,
      read: vi.fn(async () => openPull(101, HEAD1)),
    });
    expect(await runMergeTrainWork(stackWork, forbidden.io)).toMatchObject({
      kind: "landed",
      memberResults: [{ batchId: "MB-10", status: "needs_action" }],
    });
    expect(forbiddenPut).toHaveBeenCalledTimes(1);

    const partialRoutes = new Map<string, unknown>([
      [pullPath(101), openPull(101, HEAD1)],
      [pullPath(102), openPull(102, HEAD2)],
    ]);
    const partialPut = vi.fn(async (path: string) => {
      if (path === `${pullPath(101)}/merge`) {
        return Response.json(
          { sha: LANDED1, merged: true, message: "Merged" },
          { status: 200 },
        );
      }
      return Response.json({ message: "Rejected" }, { status: 422 });
    });
    const partial = makeTrainIO({
      put: partialPut,
      read: vi.fn(async (path: string) => {
        const value = partialRoutes.get(path);
        if (value === undefined) throw new Error("Unexpected read " + path);
        return value;
      }),
    });
    expect(await runMergeTrainWork(stackWork, partial.io)).toMatchObject({
      kind: "unknown",
      reason: expect.stringContaining("Partial stack landing after PR #101"),
    });

    // Refuses to merge a child PR whose base never retargets to main.
    const stuckRoutes = new Map<string, unknown>([
      [pullPath(101), openPull(101, HEAD1)],
      [pullPath(102), stackedPull102],
    ]);
    const stuckPut = vi.fn(async (path: string) => {
      if (path === `${pullPath(101)}/merge`) {
        return Response.json(
          { sha: LANDED1, merged: true, message: "Merged" },
          { status: 200 },
        );
      }
      throw new Error("Should never PUT /merge when child base != main");
    });
    const stuck = makeTrainIO({
      put: stuckPut,
      read: vi.fn(async (path: string) => {
        const value = stuckRoutes.get(path);
        if (value === undefined) throw new Error("Unexpected read " + path);
        return value;
      }),
    });
    expect(await runMergeTrainWork(stackWork, stuck.io)).toMatchObject({
      kind: "unknown",
      reason: expect.stringContaining("did not retarget to main"),
    });
    expect(stuckPut).toHaveBeenCalledTimes(1);
  });
});
