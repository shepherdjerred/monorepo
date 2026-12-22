import { fixtureMergeRelease } from "@shepherdjerred/ops-model/merge-release.testing.ts";
import type { MergeTrainStatus } from "@shepherdjerred/ops-model/merge-train.ts";
import { describe, expect, test, vi } from "vitest";
import {
  ORPHAN_TRAIN_REF_MIN_AGE_MS,
  parseMergeTrainRef,
  planOrphanTrainRefDeletions,
  reapOrphanMergeTrainRefsImpl,
  reapOrphanMergeTrainRefsWithClient,
  selectCandidateOrphanTrainRefs,
  type OrphanTrainRefReaperClient,
} from "./merge-train-ref-reaper.ts";

const NOW = new Date("2026-12-22T20:00:00.000Z");
const OLD = new Date(NOW.getTime() - ORPHAN_TRAIN_REF_MIN_AGE_MS - 60_000);
const BOUNDARY = new Date(NOW.getTime() - ORPHAN_TRAIN_REF_MIN_AGE_MS);
const YOUNG = new Date(NOW.getTime() - 5 * 60_000);
const BASE_SHA = "a".repeat(40);
const SHA_1 = "1".repeat(40);
const SHA_2 = "2".repeat(40);
const SHA_3 = "3".repeat(40);
const SHA_4 = "4".repeat(40);
const SHA_5 = "5".repeat(40);
const SHA_6 = "6".repeat(40);

function train(
  id: string,
  overrides: Partial<MergeTrainStatus> = {},
): MergeTrainStatus {
  return {
    id,
    attempt: 1,
    revision: 2,
    flakeRetries: 0,
    state: "merged",
    baseSha: BASE_SHA,
    branchName: `merge-train/${id}-a1`,
    trainSha: SHA_1,
    parentTrainId: null,
    members: [
      {
        batchId: "MB-1",
        members: [{ pr: 101, headSha: SHA_1 }],
        status: "landed",
        expectedTreeSha: SHA_2,
        githubRequestId: null,
        landedCommits: [SHA_3],
      },
    ],
    reason: null,
    terminal: true,
    needsAction: false,
    createdAt: "2026-12-22T18:00:00.000Z",
    updatedAt: "2026-12-22T18:10:00.000Z",
    ...overrides,
  };
}

function implDeps(
  request: (url: string, init: RequestInit) => Promise<Response>,
) {
  return {
    env: {
      OPS_HUB_URL: "https://hub.invalid",
      MERGE_WORKER_TOKEN: "worker-token",
      MERGE_GITHUB_APP_ID: "42",
      MERGE_GITHUB_APP_INSTALLATION_ID: "99",
      MERGE_GITHUB_APP_PRIVATE_KEY: "fixture-key",
    },
    signal: new AbortController().signal,
    release: fixtureMergeRelease("active"),
    mint: vi.fn(async () => ({
      token: "ghs_reaper",
      expiresAt: new Date(NOW.getTime() + 60_000),
    })),
    request,
    now: () => NOW,
  };
}

describe("parseMergeTrainRef", () => {
  test("parses merge-train and merge-train-staging refs and rejects unrecognized names", () => {
    expect(
      parseMergeTrainRef({
        ref: "refs/heads/merge-train/MT-12-a2",
        sha: SHA_1,
      }),
    ).toEqual({
      ref: "refs/heads/merge-train/MT-12-a2",
      branch: "merge-train/MT-12-a2",
      trainId: "MT-12",
      attempt: 2,
      sha: SHA_1,
    });
    expect(
      parseMergeTrainRef({
        ref: "refs/heads/merge-train-staging/MT-9-a1",
        sha: SHA_2,
      }),
    ).toEqual({
      ref: "refs/heads/merge-train-staging/MT-9-a1",
      branch: "merge-train-staging/MT-9-a1",
      trainId: "MT-9",
      attempt: 1,
      sha: SHA_2,
    });
    expect(
      parseMergeTrainRef({
        ref: "refs/heads/merge-train/manual-debug",
        sha: SHA_3,
      }),
    ).toBeNull();
    expect(
      parseMergeTrainRef({ ref: "refs/heads/main", sha: SHA_3 }),
    ).toBeNull();
  });
});

describe("selectCandidateOrphanTrainRefs", () => {
  test("selects terminal trains and superseded attempts while protecting every active current attempt", () => {
    const selection = selectCandidateOrphanTrainRefs(
      [
        { ref: "refs/heads/merge-train/MT-1-a1", sha: SHA_1 },
        { ref: "refs/heads/merge-train-staging/MT-2-a1", sha: SHA_2 },
        { ref: "refs/heads/merge-train/MT-3-a1", sha: SHA_3 },
        { ref: "refs/heads/merge-train/MT-3-a2", sha: SHA_4 },
        { ref: "refs/heads/merge-train-staging/MT-4-a1", sha: SHA_5 },
        { ref: "refs/heads/merge-train/MT-99-a1", sha: SHA_6 },
        { ref: "refs/heads/merge-train/custom-note", sha: SHA_1 },
      ],
      {
        items: [
          train("MT-1", { state: "merged", terminal: true, attempt: 1 }),
          train("MT-2", { state: "bisected", terminal: true, attempt: 1 }),
          train("MT-3", {
            state: "verifying",
            terminal: false,
            attempt: 2,
            branchName: "merge-train/MT-3-a2",
          }),
          train("MT-4", {
            state: "assembling",
            terminal: false,
            attempt: 1,
            branchName: null,
          }),
        ],
        truncated: false,
      },
    );

    expect(selection.candidates.map((c) => c.branch)).toEqual([
      "merge-train/MT-1-a1",
      "merge-train-staging/MT-2-a1",
      "merge-train/MT-3-a1",
      "merge-train/MT-99-a1",
    ]);
    expect(selection.keptActiveRefs).toEqual([
      "merge-train/MT-3-a2",
      "merge-train-staging/MT-4-a1",
    ]);
    expect(selection.skippedRefs).toEqual([
      "refs/heads/merge-train/custom-note (unrecognized)",
    ]);
  });

  test("fails closed on unknown trains when a truncated train list contains no terminal rows", () => {
    const truncatedAllActive = selectCandidateOrphanTrainRefs(
      [{ ref: "refs/heads/merge-train/MT-50-a1", sha: SHA_1 }],
      {
        items: [
          train("MT-51", { state: "verifying", terminal: false, attempt: 1 }),
        ],
        truncated: true,
      },
    );
    expect(truncatedAllActive.candidates).toEqual([]);
    expect(truncatedAllActive.keptActiveRefs).toEqual(["merge-train/MT-50-a1"]);

    const truncatedWithTerminal = selectCandidateOrphanTrainRefs(
      [{ ref: "refs/heads/merge-train/MT-50-a1", sha: SHA_1 }],
      {
        items: [
          train("MT-51", { state: "verifying", terminal: false, attempt: 1 }),
          train("MT-49", { state: "merged", terminal: true, attempt: 1 }),
        ],
        truncated: true,
      },
    );
    expect(truncatedWithTerminal.candidates.map((c) => c.branch)).toEqual([
      "merge-train/MT-50-a1",
    ]);
  });
});

describe("planOrphanTrainRefDeletions", () => {
  test("requires age strictly older than 15 minutes and drains oldest-first within limit", () => {
    const plan = planOrphanTrainRefDeletions(
      [
        {
          ref: "refs/heads/merge-train/MT-1-a1",
          branch: "merge-train/MT-1-a1",
          trainId: "MT-1",
          attempt: 1,
          sha: SHA_1,
          committedAt: new Date(OLD.getTime() - 120_000),
        },
        {
          ref: "refs/heads/merge-train/MT-2-a1",
          branch: "merge-train/MT-2-a1",
          trainId: "MT-2",
          attempt: 1,
          sha: SHA_2,
          committedAt: OLD,
        },
        {
          ref: "refs/heads/merge-train/MT-3-a1",
          branch: "merge-train/MT-3-a1",
          trainId: "MT-3",
          attempt: 1,
          sha: SHA_3,
          committedAt: new Date(OLD.getTime() - 60_000),
        },
        {
          ref: "refs/heads/merge-train/MT-4-a1",
          branch: "merge-train/MT-4-a1",
          trainId: "MT-4",
          attempt: 1,
          sha: SHA_4,
          committedAt: BOUNDARY,
        },
        {
          ref: "refs/heads/merge-train/MT-5-a1",
          branch: "merge-train/MT-5-a1",
          trainId: "MT-5",
          attempt: 1,
          sha: SHA_5,
          committedAt: YOUNG,
        },
      ],
      NOW,
      2,
    );

    expect(plan.toDelete.map((c) => c.branch)).toEqual([
      "merge-train/MT-1-a1",
      "merge-train/MT-3-a1",
    ]);
    expect(plan.tooYoung).toEqual([
      "merge-train/MT-4-a1",
      "merge-train/MT-5-a1",
    ]);
    expect(plan.deferredRefs).toBe(1);
  });
});

describe("reapOrphanMergeTrainRefsWithClient", () => {
  test("deletes old terminal and superseded refs, skips young/gone, and never inspects active current refs", async () => {
    const inspectedShas: string[] = [];
    const deleted: string[] = [];
    const client: OrphanTrainRefReaperClient = {
      listTrains: () =>
        Promise.resolve({
          items: [
            train("MT-1", { state: "merged", terminal: true, attempt: 1 }),
            train("MT-2", { state: "failed", terminal: true, attempt: 1 }),
            train("MT-3", { state: "verifying", terminal: false, attempt: 2 }),
          ],
          truncated: false,
        }),
      listTrainRefs: () =>
        Promise.resolve([
          { ref: "refs/heads/merge-train/MT-1-a1", sha: SHA_1 },
          { ref: "refs/heads/merge-train-staging/MT-2-a1", sha: SHA_2 },
          { ref: "refs/heads/merge-train/MT-3-a1", sha: SHA_3 },
          { ref: "refs/heads/merge-train/MT-3-a2", sha: SHA_4 },
        ]),
      readCommitDate: (sha) => {
        inspectedShas.push(sha);
        if (sha === SHA_2) return Promise.resolve(YOUNG);
        return Promise.resolve(OLD);
      },
      deleteBranchRef: (branch) => {
        deleted.push(branch);
        return Promise.resolve(
          branch === "merge-train/MT-3-a1" ? "gone" : "deleted",
        );
      },
    };
    const heartbeats: unknown[] = [];

    const result = await reapOrphanMergeTrainRefsWithClient(
      client,
      NOW,
      (progress) => heartbeats.push(progress),
    );

    expect(inspectedShas).toEqual([SHA_1, SHA_2, SHA_3]);
    expect(deleted).toEqual(["merge-train/MT-1-a1", "merge-train/MT-3-a1"]);
    expect(result).toEqual({
      deletedRefs: ["merge-train/MT-1-a1"],
      skippedRefs: [
        "merge-train-staging/MT-2-a1 (young)",
        "merge-train/MT-3-a1 (gone)",
      ],
      keptActiveRefs: ["merge-train/MT-3-a2"],
      deferredRefs: 0,
    });
    expect(heartbeats.length).toBeGreaterThan(0);
  });

  test("degrades cleanly when Hub /internal/v1/trains returns 404 during rolling deploy", async () => {
    const result = await reapOrphanMergeTrainRefsImpl(
      implDeps(vi.fn(async () => new Response("Not Found", { status: 404 }))),
    );

    expect(result).toEqual({
      deletedRefs: [],
      skippedRefs: ["trains-endpoint-unavailable"],
      keptActiveRefs: [],
      deferredRefs: 0,
    });
  });

  test("executes full Hub + GitHub sweep via reapOrphanMergeTrainRefsImpl", async () => {
    const deletedUrls: string[] = [];
    const request = vi.fn(async (url: string, init: RequestInit) => {
      if (url === "https://hub.invalid/api/merge/internal/v1/trains") {
        expect(new Headers(init.headers).get("Authorization")).toBe(
          "Bearer worker-token",
        );
        return Response.json({
          items: [
            train("MT-11", { state: "bisected", terminal: true, attempt: 1 }),
            train("MT-12", { state: "verifying", terminal: false, attempt: 2 }),
          ],
          truncated: false,
        });
      }
      if (url.endsWith("/git/matching-refs/heads/merge-train/")) {
        return Response.json([
          {
            ref: "refs/heads/merge-train/MT-11-a1",
            object: { sha: SHA_1, type: "commit" },
          },
          {
            ref: "refs/heads/merge-train/MT-12-a1",
            object: { sha: SHA_2, type: "commit" },
          },
          {
            ref: "refs/heads/merge-train/MT-12-a2",
            object: { sha: SHA_3, type: "commit" },
          },
        ]);
      }
      if (url.endsWith("/git/matching-refs/heads/merge-train-staging/")) {
        return Response.json([
          {
            ref: "refs/heads/merge-train-staging/MT-11-a1",
            object: { sha: SHA_4, type: "commit" },
          },
        ]);
      }
      if (url.includes("/git/commits/")) {
        return Response.json({ committer: { date: OLD.toISOString() } });
      }
      if (init.method === "DELETE") {
        deletedUrls.push(url);
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected request: ${init.method ?? "GET"} ${url}`);
    });

    const result = await reapOrphanMergeTrainRefsImpl(implDeps(request));

    expect(result).toEqual({
      deletedRefs: [
        "merge-train-staging/MT-11-a1",
        "merge-train/MT-11-a1",
        "merge-train/MT-12-a1",
      ],
      skippedRefs: [],
      keptActiveRefs: ["merge-train/MT-12-a2"],
      deferredRefs: 0,
    });
    expect(deletedUrls).toEqual([
      "https://api.github.com/repos/shepherdjerred/monorepo/git/refs/heads/merge-train-staging/MT-11-a1",
      "https://api.github.com/repos/shepherdjerred/monorepo/git/refs/heads/merge-train/MT-11-a1",
      "https://api.github.com/repos/shepherdjerred/monorepo/git/refs/heads/merge-train/MT-12-a1",
    ]);
  });
});
