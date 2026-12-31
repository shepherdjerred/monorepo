import {
  MergeTrainStatusSchema,
  type MergeTrainMember,
  type MergeTrainStatus,
} from "@shepherdjerred/ops-model/merge-train.ts";
import { describe, expect, test } from "vitest";
import { coveredMain } from "./infrastructure/train/covered-main.ts";
import { splitForBisect } from "./domain/train-reassemble.ts";
import {
  applyTrainOutcome,
  claimTrainSnapshot,
  trainClaimKind,
  trainNeedsAction,
} from "./domain/train-scheduler.ts";

const baseSha = "a".repeat(40);
const nextBase = "b".repeat(40);
const trainSha = "c".repeat(40);
const tree1 = "1".repeat(40);
const tree2 = "2".repeat(40);
const commit1 = "3".repeat(40);
const commit2 = "4".repeat(40);

function member(index: number): MergeTrainMember {
  return {
    batchId: `MB-${String(index)}`,
    members: [{ pr: 100 + index, headSha: String(index).repeat(40) }],
    status: "included",
    expectedTreeSha: null,
    githubRequestId: null,
    landedCommits: [],
  };
}

function train(overrides: Partial<MergeTrainStatus> = {}): MergeTrainStatus {
  return {
    id: "MT-1",
    attempt: 1,
    revision: 1,
    flakeRetries: 0,
    state: "assembling",
    baseSha,
    branchName: null,
    trainSha: null,
    parentTrainId: null,
    members: [member(1), member(2), member(3)],
    reason: null,
    terminal: false,
    needsAction: false,
    createdAt: "2026-12-21T10:00:00Z",
    updatedAt: "2026-12-21T10:00:00Z",
    ...overrides,
  };
}

describe("merge train state machine", () => {
  test("assembles clean members, evicts conflicts individually, verifies, lands, and merges", () => {
    const assembled = applyTrainOutcome(train(), "assemble", {
      kind: "assembled",
      baseSha,
      branchName: "merge-train/MT-1-a1",
      trainSha,
      included: [
        { batchId: "MB-1", expectedTreeSha: tree1 },
        { batchId: "MB-3", expectedTreeSha: tree2 },
      ],
      evicted: [
        { batchId: "MB-2", pr: 102, reason: "Merge conflict against main" },
      ],
    });
    expect(assembled.state).toBe("verifying");
    expect(assembled.branchName).toBe("merge-train/MT-1-a1");
    expect(assembled.members[0]?.expectedTreeSha).toBe(tree1);
    expect(assembled.members[1]?.status).toBe("evicted_conflict");
    expect(assembled.members[2]?.expectedTreeSha).toBe(tree2);

    const verified = applyTrainOutcome(assembled, "verify", {
      kind: "verified",
      pipelineUrl: "https://woodpecker.sjer.red/repos/1/pipeline/500",
    });
    expect(verified.state).toBe("ready");
    expect(trainClaimKind(verified, false)).toBe("land");

    const held = applyTrainOutcome(verified, "land", {
      kind: "pending",
      reason: "Main is pending.",
    });
    expect(held.state).toBe("ready");

    const landed = applyTrainOutcome(
      claimTrainSnapshot(verified, "land"),
      "land",
      {
        kind: "landed",
        reason: "Landed 2/2 batches",
        memberResults: [
          { batchId: "MB-1", status: "landed", commits: [commit1] },
          { batchId: "MB-3", status: "landed", commits: [commit2] },
        ],
      },
    );
    expect(landed.state).toBe("landed");
    expect(landed.members[0]?.landedCommits).toEqual([commit1]);
    expect(landed.members[2]?.landedCommits).toEqual([commit2]);

    const merged = applyTrainOutcome(landed, "reconcile", {
      kind: "merged",
      memberResults: [
        { batchId: "MB-1", status: "landed", commits: [commit1] },
        { batchId: "MB-3", status: "landed", commits: [commit2] },
      ],
      mainPipeline: {
        status: "success",
        id: 501,
        url: "https://woodpecker.sjer.red/repos/1/pipeline/501",
        urls: ["https://woodpecker.sjer.red/repos/1/pipeline/501"],
        reason: "Main CI green",
        duplicateCount: 0,
      },
    });
    expect(merged.state).toBe("merged");
    expect(trainClaimKind(merged, false)).toBe("cleanup");
  });
});

describe("splitting failed merge trains", () => {
  test("auto-bisects multi-batch train on CI failure and isolates single batch at K=1", () => {
    const multi = applyTrainOutcome(
      train({
        state: "verifying",
        branchName: "merge-train/MT-1-a1",
        trainSha,
      }),
      "verify",
      {
        kind: "ci-failed",
        reason: "verify failed",
        pipelineUrl: "https://woodpecker.sjer.red/repos/1/pipeline/502",
      },
    );
    expect(multi.state).toBe("bisected");
    const [left, right] = splitForBisect(multi, train().members);
    expect(left.members.map((m) => m.batchId)).toEqual(["MB-1"]);
    expect(right.members.map((m) => m.batchId)).toEqual(["MB-2", "MB-3"]);

    const solo = applyTrainOutcome(
      train({
        state: "verifying",
        members: [member(1)],
        branchName: "merge-train/MT-2-a1",
        trainSha,
      }),
      "verify",
      { kind: "ci-failed", reason: "lint failed" },
    );
    expect(solo.state).toBe("failed");
    expect(solo.members[0]?.status).toBe("needs_action");
  });

  test("a root hint keeps the stack whole and clears both children's old evidence", () => {
    const stack = {
      ...member(2),
      members: [...member(2).members, ...member(5).members],
    };
    const active = [member(1), stack, member(3), member(4)].map((item) => ({
      ...item,
      expectedTreeSha: tree1,
      githubRequestId: "previous",
      landedCommits: [commit1],
      reason: "Previous verification",
    }));
    const [rest, alone] = splitForBisect(train(), active, stack.batchId);
    expect(rest.members).toEqual([member(1), member(3), member(4)]);
    expect(alone.members).toEqual([stack]);
    expect(rest.reason).toBe("Verifying MT-1 without MB-2");
    expect(alone.reason).toBe("Verifying MB-2 separately from MT-1");
  });

  test("a three-batch child can isolate the middle or last stack without changing split depth", () => {
    const parent = train({ parentTrainId: "MT-7" });
    const stack = {
      ...member(2),
      members: [...member(2).members, ...member(5).members],
    };
    const active = [member(1), stack, member(3)];
    for (const target of [stack, member(3)]) {
      const [pair, single] = splitForBisect(parent, active, target.batchId);
      expect(pair.members).toEqual(
        active.filter((m) => m.batchId !== target.batchId),
      );
      expect(single.members).toEqual([target]);
    }
    for (const size of [4, 5, 6, 7, 8]) {
      const larger = Array.from({ length: size }, (_, index) =>
        member(index + 1),
      );
      expect(splitForBisect(parent, larger, stack.batchId)).toEqual(
        splitForBisect(parent, larger),
      );
    }
  });

  test("an absent, stale or ambiguous hint and small or non-routine trains keep the ordinary halves", () => {
    const cases = [
      { parent: train(), ids: [1, 2, 3], hint: undefined },
      { parent: train(), ids: [1, 2, 3], hint: "MB-9" },
      { parent: train(), ids: [1, 2, 2], hint: "MB-2" },
      { parent: train(), ids: [1, 2], hint: "MB-1" },
      {
        parent: train({ parentTrainId: "MT-7" }),
        ids: [1, 2, 3],
        hint: "MB-1",
      },
      {
        parent: train({ parentTrainId: "MT-7" }),
        ids: [1, 2, 3],
        hint: "MB-9",
      },
      {
        parent: train({ parentTrainId: "MT-7" }),
        ids: [1, 2, 2],
        hint: "MB-2",
      },
      {
        parent: train({ parentTrainId: "MT-7", incidentId: "INC-1" }),
        ids: [1, 2, 3],
        hint: "MB-2",
      },
      { parent: train({ incidentId: "INC-1" }), ids: [1, 2, 3], hint: "MB-2" },
    ];
    for (const { parent, ids, hint } of cases) {
      const active = ids.map((id) => member(id));
      const [left, right] = splitForBisect(parent, active, hint);
      expect(left.members).toEqual(active.slice(0, 1));
      expect(right.members).toEqual(active.slice(1));
      expect(left.reason).toBe("Bisected left half of MT-1");
      expect(right.reason).toBe("Bisected right half of MT-1");
    }
  });
});

describe("merge train retries and intervention", () => {
  test("stale-base increments attempt automatically and expired landing lease fences into unknown", () => {
    const reassembled = applyTrainOutcome(
      train({
        state: "verifying",
        branchName: "merge-train/MT-1-a1",
        trainSha,
      }),
      "verify",
      {
        kind: "stale-base",
        newBaseSha: nextBase,
        reason: "Main advanced",
      },
    );
    expect(reassembled.state).toBe("assembling");
    expect(reassembled.attempt).toBe(2);
    expect(reassembled.flakeRetries).toBe(0);
    expect(reassembled.baseSha).toBe(nextBase);
    expect(reassembled.branchName).toBeNull();

    const flakeRetried = applyTrainOutcome(
      train({
        state: "verifying",
        branchName: "merge-train/MT-1-a1",
        trainSha,
      }),
      "verify",
      {
        kind: "stale-base",
        newBaseSha: baseSha,
        flakeRetry: true,
        reason: "Disjoint-lane 1x flake retry",
      },
    );
    expect(flakeRetried.state).toBe("assembling");
    expect(flakeRetried.attempt).toBe(2);
    expect(flakeRetried.flakeRetries).toBe(1);

    const { flakeRetries: _omitted, ...legacyWithoutFlakeRetries } = train();
    expect(
      MergeTrainStatusSchema.parse(legacyWithoutFlakeRetries).flakeRetries,
    ).toBe(0);

    const fenced = claimTrainSnapshot(train({ state: "landing" }), "reconcile");
    expect(fenced.state).toBe("unknown");
  });

  test("trainNeedsAction clears superseded merged trains while preserving failed, missing, and ambiguous proofs (AI-2042)", () => {
    const proof = {
      id: 501,
      url: "https://woodpecker.sjer.red/repos/1/pipeline/501",
      urls: ["https://woodpecker.sjer.red/repos/1/pipeline/501"],
      duplicateCount: 0,
      reason: "Main proof",
    };
    expect(
      trainNeedsAction({
        state: "merged",
        mainPipeline: { ...proof, status: "success" },
      }),
    ).toBe(false);
    expect(
      trainNeedsAction({
        state: "merged",
        mainPipeline: { ...proof, status: "superseded" },
      }),
    ).toBe(false);
    expect(
      trainNeedsAction({
        state: "merged",
        mainPipeline: {
          ...proof,
          status: "covered-by-later-main",
          coveredBy: {
            id: 505,
            url: "https://woodpecker.sjer.red/repos/1/pipeline/505",
            commit: "f".repeat(40),
          },
        },
      }),
    ).toBe(false);
    expect(trainNeedsAction({ state: "merged", mainPipeline: undefined })).toBe(
      false,
    );
    for (const statusName of ["failed", "missing", "ambiguous"] as const) {
      expect(
        trainNeedsAction({
          state: "merged",
          mainPipeline: { ...proof, status: statusName },
        }),
        statusName,
      ).toBe(true);
    }
    expect(trainNeedsAction({ state: "unknown" })).toBe(true);
    expect(trainNeedsAction({ state: "failed" })).toBe(false);

    const failedTrain = train({
      state: "merged",
      terminal: true,
      needsAction: true,
      members: [
        {
          ...member(1),
          status: "landed",
          landedCommits: ["d".repeat(40)],
        },
      ],
      mainPipeline: {
        ...proof,
        status: "failed",
        reason: "Exact main push did not finish successfully (failure)",
      },
    });
    const coveredBy = {
      id: 505,
      url: "https://woodpecker.sjer.red/repos/1/pipeline/505",
      commit: "f".repeat(40),
    };
    const covered = coveredMain.markTrainCoveredByLaterMain(
      failedTrain,
      coveredBy,
    );
    expect(trainNeedsAction(covered)).toBe(false);
    expect(covered.mainPipeline).toMatchObject({
      id: 501,
      status: "covered-by-later-main",
      coveredBy,
      reason:
        "Covered by later green main pipeline #505 (was: Exact main push did not finish successfully (failure))",
    });
    expect(() =>
      coveredMain.markTrainCoveredByLaterMain(
        {
          ...failedTrain,
          members: [{ ...member(1), status: "landed", landedCommits: [] }],
        },
        coveredBy,
      ),
    ).toThrow("Only a merged train");
  });
});

describe("ejecting members", () => {
  const verifying = train({
    state: "verifying",
    branchName: "merge-train/MT-1-a1",
    trainSha,
    members: [1, 2, 3].map((index) => ({
      ...member(index),
      expectedTreeSha: tree1,
    })),
  });
  const eject = (...batches: number[]) =>
    applyTrainOutcome(verifying, "verify", {
      kind: "eject",
      newBaseSha: nextBase,
      evicted: batches.map((index) => ({
        batchId: `MB-${String(index)}`,
        pr: 100 + index,
        reason: `PR #${String(100 + index)} breaks jscpd`,
      })),
      reason: "Took out the culprit",
    });

  test("re-assembles the rest as the same train", () => {
    const next = eject(2);
    expect(MergeTrainStatusSchema.parse(next)).toMatchObject({
      id: "MT-1",
      state: "assembling",
      attempt: 2,
      flakeRetries: 0,
      baseSha: nextBase,
      branchName: null,
      trainSha: null,
    });
    expect(
      next.members.map(({ status, expectedTreeSha }) => [
        status,
        expectedTreeSha,
      ]),
    ).toEqual([
      ["included", null],
      ["needs_action", null],
      ["included", null],
    ]);
    expect(next.members[1]?.reason).toBe("PR #102 breaks jscpd");
  });

  test("fails the train when nobody is left, keeping its branch for cleanup", () => {
    const next = eject(1, 2, 3);
    expect(next).toMatchObject({
      state: "failed",
      attempt: 1,
      branchName: "merge-train/MT-1-a1",
    });
    expect(trainClaimKind(next, false)).toBe("cleanup");
  });

  test("refuses a batch that is not aboard, and any step but verify", () => {
    expect(() => eject(7)).toThrow("not in this merge train");
    expect(() =>
      applyTrainOutcome(verifying, "land", {
        kind: "eject",
        newBaseSha: nextBase,
        evicted: [{ batchId: "MB-1", reason: "x" }],
        reason: "x",
      }),
    ).toThrow("Invalid land train outcome");
  });

  test("counts infrastructure retries on their own", () => {
    const retried = applyTrainOutcome(verifying, "verify", {
      kind: "stale-base",
      newBaseSha: nextBase,
      infraRetry: true,
      reason: "killed",
    });
    expect(retried).toMatchObject({ attempt: 2, infraRetries: 1 });
    expect(eject(2).infraRetries).toBeUndefined();
  });
});

test("a train that lands nothing fails, with each member's own outcome", () => {
  const landing = train({
    state: "landing",
    members: [member(1), member(2)],
  });
  const memberResults = [
    {
      batchId: "MB-1",
      status: "needs_action" as const,
      commits: [],
      reason: "GitHub rejected Merge Train landing (conflict)",
    },
    { batchId: "MB-2", status: "aborted" as const, commits: [] },
  ];
  const failed = applyTrainOutcome(landing, "land", {
    kind: "landed",
    reason: "No train batches could land on GitHub.",
    memberResults,
  });
  expect(failed).toMatchObject({
    state: "failed",
    reason:
      "No batch from this train landed on main. MB-1: GitHub rejected Merge Train landing (conflict)",
  });
  expect(failed.mainPipeline).toBeUndefined();
  expect(failed.members.map((item) => item.status)).toEqual([
    "needs_action",
    "aborted",
  ]);

  // An older worker still reports a main proof for such a train.
  const legacy = applyTrainOutcome(
    { ...landing, state: "landed" },
    "reconcile",
    {
      kind: "merged",
      memberResults,
      mainPipeline: {
        status: "success",
        urls: [],
        reason: "No commits landed on main for this train.",
        duplicateCount: 0,
      },
    },
  );
  expect(legacy.state).toBe("failed");
  expect(legacy.mainPipeline).toBeUndefined();
});
