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
  pairOnly?: Set<string>;
  trees: Map<string, { sha: string; tree: string }>;
}): TrainGitApi {
  let tip: string = SHA.base;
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
      if (init.method === "PATCH") {
        expect(path).toMatch(
          /\/git\/refs\/heads\/merge-train-staging\/MT-7-a1$/u,
        );
        const ref = z
          .object({ sha: z.string(), force: z.literal(true) })
          .parse(JSON.parse(init.body ?? "{}"));
        tip = ref.sha;
        return Response.json({ object: { sha: tip } });
      }
      if (path.endsWith("/merges") && init.method === "POST") {
        const parsed = z
          .object({ head: z.string() })
          .parse(JSON.parse(init.body ?? "{}"));
        if (
          options.conflictHeads.has(parsed.head) ||
          (tip !== SHA.base && options.pairOnly?.has(parsed.head) === true)
        ) {
          return Response.json({ message: "Merge conflict" }, { status: 409 });
        }
        const merged = options.trees.get(parsed.head);
        if (merged === undefined) {
          throw new Error(`Missing tree fixture for ${parsed.head}`);
        }
        tip = merged.sha;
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
  test("defers a conflict with an earlier PR when the batch merges alone", async () => {
    const api = makeApi({
      pulls: new Map([
        [pullPath(101), trainOpenPull(101, SHA.head1, SHA.base, true)],
        [pullPath(102), trainOpenPull(102, SHA.head2, SHA.base, true)],
        [pullPath(103), trainOpenPull(103, SHA.head3, SHA.base, null)],
      ]),
      conflictHeads: new Set(),
      pairOnly: new Set([SHA.head2, SHA.head3]),
      trees: new Map([
        [SHA.head1, { sha: SHA.merge1, tree: SHA.tree1 }],
        [SHA.head2, { sha: SHA.merge2, tree: SHA.tree2 }],
        [SHA.head3, { sha: SHA.merge2, tree: SHA.tree2 }],
      ]),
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

function conflictingBatch(mergeable: boolean | null = null) {
  const work = makeWork([
    { batchId: "MB-1", pr: 101, headSha: SHA.head1 },
    { batchId: "MB-2", pr: 102, headSha: SHA.head2 },
  ]);
  const api = makeApi({
    pulls: new Map([
      [pullPath(101), trainOpenPull(101, SHA.head1, SHA.base)],
      [pullPath(102), trainOpenPull(102, SHA.head2, SHA.base, mergeable)],
      [pullPath(103), trainOpenPull(103, SHA.head3, SHA.base)],
    ]),
    conflictHeads: new Set([SHA.head2]),
    trees: new Map([
      [SHA.head1, { sha: SHA.merge1, tree: SHA.tree1 }],
      [SHA.head3, { sha: SHA.merge2, tree: SHA.tree2 }],
    ]),
  });
  return { work, api };
}

describe("vacancies before verification", () => {
  test("offers the vacancies before publishing any verification commit", async () => {
    const { work, api } = conflictingBatch();
    const outcome = await assembleTrain({ ...work, refillEnabled: true }, api);
    expect(outcome).toMatchObject({
      kind: "refill",
      baseSha: SHA.base,
      evicted: [{ batchId: "MB-2", pr: 102 }],
    });
    const calls = vi.mocked(api.send).mock.calls;
    expect(
      calls.filter(([path]) => path.endsWith("/git/commits")),
    ).toHaveLength(0);
    expect(calls.filter(([path]) => path.endsWith("/git/refs"))).toHaveLength(
      1,
    );
    expect(calls.at(-1)?.[1].method).toBe("DELETE");
  });

  test("a refill grant never brings an empty train back", async () => {
    const { work, api } = conflictingBatch();
    const outcome = await assembleTrain(
      { ...work, members: work.members.slice(1), refillEnabled: true },
      api,
    );
    expect(outcome.kind).toBe("all-evicted");
  });

  test("a full train still publishes immediately when granted a refill", async () => {
    const { work, api } = conflictingBatch();
    const outcome = await assembleTrain(
      { ...work, members: work.members.slice(0, 1), refillEnabled: true },
      api,
    );
    expect(outcome.kind).toBe("assembled");
  });
});

describe("conflict on the pinned main commit", () => {
  test.each([true, false, null])(
    "trusts an isolated 409 over mergeable=%s",
    async (mergeable) => {
      const { work, api } = conflictingBatch(mergeable);
      const outcome = await assembleTrain(work, api);
      expect(
        vi
          .mocked(api.send)
          .mock.calls.filter(([path]) => path.endsWith("/merges")),
      ).toHaveLength(3);
      expect(outcome).toMatchObject({
        kind: "assembled",
        included: [{ batchId: "MB-1", expectedTreeSha: SHA.tree1 }],
        evicted: [
          {
            batchId: "MB-2",
            pr: 102,
            reason: expect.stringContaining("merge conflict against main"),
          },
        ],
      });
      if (outcome.kind === "assembled")
        expect(outcome.evicted[0]?.requeue).toBeUndefined();
    },
  );

  test.each([true, false])(
    "replays the full stack and restores the earlier prefix (clean alone: %s)",
    async (cleanAlone) => {
      const { work, api } = conflictingBatch();
      const stacked = work.members.map((entry) =>
        entry.batchId === "MB-2"
          ? {
              ...entry,
              members: [{ pr: 103, headSha: SHA.head3 }, ...entry.members],
            }
          : entry,
      );
      const operations: string[] = [];
      const outcome = await assembleTrain(
        { ...work, members: stacked },
        {
          ...api,
          send: async (path, init) => {
            if (path.endsWith("/merges") || init.method === "PATCH") {
              const body = z
                .union([
                  z.object({ head: z.string() }),
                  z.object({ sha: z.string() }),
                ])
                .parse(JSON.parse(init.body ?? "{}"));
              operations.push("head" in body ? body.head : body.sha);
              if (
                cleanAlone &&
                "head" in body &&
                body.head === SHA.head2 &&
                operations.includes(SHA.base)
              )
                return new Response(null, { status: 204 });
            }
            return api.send(path, init);
          },
        },
      );
      expect(operations).toEqual([
        SHA.head1,
        SHA.head3,
        SHA.head2,
        SHA.base,
        SHA.head3,
        SHA.head2,
        SHA.merge1,
      ]);
      expect(outcome).toMatchObject({
        kind: "assembled",
        included: [{ batchId: "MB-1", expectedTreeSha: SHA.tree1 }],
        evicted: [
          {
            batchId: "MB-2",
            pr: 102,
            ...(cleanAlone ? { requeue: true } : {}),
            reason: expect.stringContaining(
              cleanAlone ? "batch merges alone" : "merge conflict against main",
            ),
          },
        ],
      });
    },
  );

  test("does not blame a head that changed during conflict diagnosis", async () => {
    const { work, api } = conflictingBatch();
    let changed = false;
    const result = await assembleTrain(work, {
      ...api,
      read: async (path) =>
        changed && path === pullPath(102)
          ? trainOpenPull(102, SHA.head3, SHA.base)
          : api.read(path),
      send: async (path, init) => {
        const response = await api.send(path, init);
        if (response.status === 409) changed = true;
        return response;
      },
    });
    expect(result).toMatchObject({
      evicted: [
        { pr: 102, reason: expect.stringContaining("changed state or head") },
      ],
    });
  });

  test("defers an obsolete conflict when main advanced during assembly", async () => {
    const { work, api } = conflictingBatch(false);
    const result = await assembleTrain(work, {
      ...api,
      main: vi
        .fn(api.main)
        .mockResolvedValueOnce(SHA.base)
        .mockResolvedValue(SHA.merge2),
    });
    expect(result).toMatchObject({
      evicted: [
        {
          pr: 102,
          requeue: true,
          reason: expect.stringContaining("main moved"),
        },
      ],
    });
  });

  test("keeps an inconclusive probe eligible without claiming a pair conflict", async () => {
    const { work, api } = conflictingBatch(false);
    let merges = 0;
    const result = await assembleTrain(work, {
      ...api,
      send: async (path, init) => {
        if (path.endsWith("/merges") && ++merges === 3)
          return new Response(null, { status: 503 });
        return api.send(path, init);
      },
    });
    expect(result).toMatchObject({
      evicted: [
        { pr: 102, requeue: true, reason: expect.stringContaining("HTTP 503") },
      ],
    });
  });

  test.each([
    { status: 503, error: "HTTP 503" },
    { status: 200, error: "Unexpected tip" },
  ])(
    "aborts before publishing if prefix restoration fails ($error)",
    async ({ status, error }) => {
      const { work, api } = conflictingBatch();
      let updates = 0;
      const calls: string[] = [];
      await expect(
        assembleTrain(work, {
          ...api,
          send: async (path, init) => {
            calls.push(init.method + " " + path);
            if (init.method === "PATCH" && ++updates === 2)
              return Response.json({ object: { sha: SHA.base } }, { status });
            return api.send(path, init);
          },
        }),
      ).rejects.toThrow(error);
      expect(calls.some((call) => call.endsWith("/git/commits"))).toBe(false);
      expect(calls.at(-1)).toMatch(/^DELETE .*merge-train-staging\/MT-7-a1$/u);
    },
  );
});
