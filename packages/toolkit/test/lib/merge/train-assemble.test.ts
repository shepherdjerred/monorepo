import type { MergeTrainWork } from "@shepherdjerred/ops-model/merge-train.ts";
import { describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { pullPath } from "#lib/git-spice/merge-stack.ts";
import { assembleTrain, type TrainGitApi } from "#lib/merge/train-assemble.ts";
import { trainOpenPull } from "./fixtures.ts";

const SHA = {
  base: "a".repeat(40),
  head1: "1".repeat(40),
  head2: "2".repeat(40),
  head3: "3".repeat(40),
  tree1: "4".repeat(40),
  tree2: "5".repeat(40),
  merge1: "6".repeat(40),
  merge2: "7".repeat(40),
  train: "8".repeat(40),
} as const;

function makeWork(
  entries: readonly { batchId: string; pr: number; headSha: string }[],
): MergeTrainWork {
  return {
    id: "MT-7",
    attempt: 1,
    revision: 2,
    kind: "assemble",
    baseSha: SHA.base,
    branchName: null,
    trainSha: null,
    members: entries.map(({ batchId, pr, headSha }) => ({
      batchId,
      members: [{ pr, headSha }],
      status: "included",
      expectedTreeSha: null,
      githubRequestId: null,
      landedCommits: [],
    })),
  };
}

function makeApi(options: {
  pulls: Map<string, unknown>;
  conflictHeads: Set<string>;
  trees: Map<string, { sha: string; tree: string }>;
}): TrainGitApi {
  return {
    main: vi.fn(async () => SHA.base),
    read: vi.fn(async (path: string) => {
      const value = options.pulls.get(path);
      if (value === undefined) throw new Error(`Unexpected read ${path}`);
      return value;
    }),
    send: vi.fn(async (path: string, init) => {
      if (init.method === "DELETE") return new Response(null, { status: 204 });
      if (path.endsWith("/git/refs") && init.method === "POST") {
        return Response.json({}, { status: 201 });
      }
      if (path.endsWith("/merges") && init.method === "POST") {
        const parsed = z
          .object({ head: z.string() })
          .parse(JSON.parse(init.body ?? "{}"));
        if (options.conflictHeads.has(parsed.head)) {
          return Response.json({ message: "Merge conflict" }, { status: 409 });
        }
        const merged = options.trees.get(parsed.head);
        if (merged === undefined) {
          throw new Error(`Missing tree fixture for ${parsed.head}`);
        }
        return Response.json(
          { sha: merged.sha, commit: { tree: { sha: merged.tree } } },
          { status: 201 },
        );
      }
      if (path.endsWith("/git/commits") && init.method === "POST") {
        return Response.json({ sha: SHA.train }, { status: 201 });
      }
      return Response.json({}, { status: 200 });
    }),
  };
}

describe("assembleTrain pairwise conflict deferral", () => {
  test("defers 409 conflicts with earlier train PRs when still mergeable or unknown against main", async () => {
    const api = makeApi({
      pulls: new Map([
        [pullPath(101), trainOpenPull(101, SHA.head1, SHA.base, true)],
        [pullPath(102), trainOpenPull(102, SHA.head2, SHA.base, true)],
        [pullPath(103), trainOpenPull(103, SHA.head3, SHA.base, null)],
      ]),
      conflictHeads: new Set([SHA.head2, SHA.head3]),
      trees: new Map([[SHA.head1, { sha: SHA.merge1, tree: SHA.tree1 }]]),
    });
    const outcome = await assembleTrain(
      makeWork([
        { batchId: "MB-1", pr: 101, headSha: SHA.head1 },
        { batchId: "MB-2", pr: 102, headSha: SHA.head2 },
        { batchId: "MB-3", pr: 103, headSha: SHA.head3 },
      ]),
      api,
    );
    expect(outcome).toEqual({
      kind: "assembled",
      baseSha: SHA.base,
      branchName: "merge-train/MT-7-a1",
      trainSha: SHA.train,
      included: [{ batchId: "MB-1", expectedTreeSha: SHA.tree1 }],
      evicted: [
        {
          batchId: "MB-2",
          pr: 102,
          reason: expect.stringContaining("Deferred to next Merge Train"),
          requeue: true,
        },
        {
          batchId: "MB-3",
          pr: 103,
          reason: expect.stringContaining("Deferred to next Merge Train"),
          requeue: true,
        },
      ],
    });
  });

  test("hard-evicts a 409 conflict on the first member even if GitHub mergeable is stale true", async () => {
    const api = makeApi({
      pulls: new Map([
        [pullPath(101), trainOpenPull(101, SHA.head1, SHA.base, true)],
        [pullPath(102), trainOpenPull(102, SHA.head2, SHA.base, true)],
      ]),
      conflictHeads: new Set([SHA.head1]),
      trees: new Map([[SHA.head2, { sha: SHA.merge2, tree: SHA.tree2 }]]),
    });
    const outcome = await assembleTrain(
      makeWork([
        { batchId: "MB-1", pr: 101, headSha: SHA.head1 },
        { batchId: "MB-2", pr: 102, headSha: SHA.head2 },
      ]),
      api,
    );
    expect(outcome).toEqual({
      kind: "assembled",
      baseSha: SHA.base,
      branchName: "merge-train/MT-7-a1",
      trainSha: SHA.train,
      included: [{ batchId: "MB-2", expectedTreeSha: SHA.tree2 }],
      evicted: [
        {
          batchId: "MB-1",
          pr: 101,
          reason: expect.stringContaining("merge conflict against main"),
        },
      ],
    });
  });
});
