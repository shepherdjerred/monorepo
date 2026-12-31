import { expect, test } from "vitest";
import {
  MergeSubmissionSchema,
  type MergeStatus,
} from "@shepherdjerred/ops-model/merge.ts";
import {
  applyOutcome,
  batchNeedsAction,
  candidateGroup,
  claimKind,
  claimSnapshot,
  markCoveredByLaterMain,
  mutate,
  waitSatisfied,
} from "./domain/scheduler.ts";
import { attemptTiming } from "./infrastructure/timing.ts";

const prepared = {
  baseSha: "a".repeat(40),
  treeSha: "b".repeat(40),
  stackNumber: null,
};
const status: MergeStatus = {
  id: "MB-1",
  state: "ready",
  members: [{ pr: 1, headSha: "c".repeat(40) }],
  mode: "single",
  prepared,
  attempt: 1,
  revision: 3,
  githubRequestId: null,
  reason: null,
  terminal: false,
  needsAction: false,
  queuePosition: 1,
  commits: [],
  createdAt: "2026-11-02T10:00:00Z",
  updatedAt: "2026-11-02T10:00:02Z",
};

test("wait after a handled failure blocks until a later failure or terminal outcome", () => {
  const blocked = {
    ...status,
    needsAction: true,
    state: "needs-action" as const,
  };
  expect(waitSatisfied(blocked, 1)).toBe(false);
  expect(waitSatisfied({ ...blocked, attempt: 2 }, 1)).toBe(true);
  expect(waitSatisfied({ ...status, terminal: true }, 1)).toBe(true);
});

test("stale intents never dispatch twice and unknown receipts cannot be cancelled", () => {
  for (const state of [
    "unknown",
    "dispatching",
    "reconciling",
    "landed",
  ] as const) {
    expect(claimKind(state)).toBe("reconcile");
    expect(() =>
      mutate({ ...status, state, terminal: state === "landed" }, "cancel", {
        requestId: crypto.randomUUID(),
        expectedAttempt: 1,
      }),
    ).toThrow();
  }
  expect(() =>
    applyOutcome(status, "prepare", {
      kind: "submitted",
      githubRequestId: "unreserved",
    }),
  ).toThrow();
  expect(() =>
    applyOutcome(status, "reconcile", {
      kind: "needs-action",
      reason: "No receipt",
    }),
  ).toThrow();
  expect(() =>
    applyOutcome(status, "prepare", {
      kind: "pending",
      reason: "No CI",
      affectedPr: 2,
    }),
  ).toThrow();
});

test("a denied producer can release a PR only before issuing a write", () => {
  const denied = { kind: "unauthorized", reason: "Unrelated PR" } as const;
  const producer = { ...status, producer: "ci-image-pin" as const };
  expect(applyOutcome(producer, "dispatch", denied).state).toBe("cancelled");
  expect(() => applyOutcome(status, "prepare", denied)).toThrow();
  expect(() => applyOutcome(producer, "reconcile", denied)).toThrow();
  expect(() =>
    applyOutcome(
      { ...producer, githubRequestId: "receipt" },
      "dispatch",
      denied,
    ),
  ).toThrow();
});

test("candidate observation counts only same-base routine singles, bounds size and never admits public automatic groups", () => {
  const eligible = Array.from({ length: 12 }, (_, i) => ({
    ...status,
    id: "MB-" + String(i + 1),
  }));
  expect(candidateGroup(eligible, prepared.baseSha)).toHaveLength(10);
  const small = eligible.slice(0, 4);
  expect(
    candidateGroup(
      [
        ...small,
        { ...status, incidentId: "INC-2" },
        { ...status, mode: "atomic" },
        { ...status, state: "queued" },
      ],
      prepared.baseSha,
    ),
  ).toHaveLength(0);
  expect(candidateGroup(eligible, "d".repeat(40))).toHaveLength(0);
  expect(() =>
    claimSnapshot({ ...status, mode: "automatic" }, "dispatch"),
  ).toThrow("observation only");
  expect(
    MergeSubmissionSchema.safeParse({
      mode: "automatic",
      members: status.members,
      requestId: crypto.randomUUID(),
    }).success,
  ).toBe(false);
});

test("queue, waiting for checks, GitHub and main proof times partition activity without double-counting external CI", () => {
  const commits = ["d".repeat(40)];
  const observation = {
    ...status,
    commits,
    terminal: true,
    ci: {
      startedAt: "2026-11-02T09:58:30Z",
      finishedAt: "2026-11-02T10:00:00Z",
    },
  };
  const measured = attemptTiming(
    [
      { at: 1000, status: { ...status, state: "queued" } },
      { at: 2000, status: { ...status, state: "checking" } },
      {
        at: 3000,
        status: { ...status, state: "queued", reason: "Waiting for CI" },
      },
      { at: 7000, status },
      { at: 9000, status: { ...status, state: "dispatching" } },
      { at: 12_000, status: { ...observation, state: "landed" } },
      { at: 15_000, status: { ...observation, state: "merged" } },
    ],
    16_000,
    3,
  );
  expect(measured).toMatchObject({
    queueMs: 3000,
    verificationMs: 5000,
    ciMs: 90_000,
    landingMs: 3000,
    mainProofMs: 3000,
    candidateCount: 3,
    endedAt: "1970-01-01T00:00:12Z",
    tipSha: commits[0],
    deployMs: null,
  });
  const blocked = attemptTiming(
    [{ at: 1234, status: { ...status, state: "needs-action" } }],
    3000,
    0,
  );
  expect(blocked).toMatchObject({
    queueMs: 0,
    ciMs: null,
    landingMs: null,
    mainProofMs: null,
    tipSha: null,
  });
});

test("cancelling a needs-action batch preserves prior failure context", () => {
  const failed: MergeStatus = {
    ...status,
    state: "needs-action",
    needsAction: true,
    reason: "GitHub declined the merge request (HTTP 400): bad stack",
  };
  const cancelled = mutate(failed, "cancel", {
    requestId: crypto.randomUUID(),
    expectedAttempt: 1,
  });
  expect(cancelled.state).toBe("cancelled");
  expect(cancelled.reason).toBe(
    "Cancelled by operator (was: GitHub declined the merge request (HTTP 400): bad stack)",
  );
  const plain = mutate({ ...status, state: "queued", reason: null }, "cancel", {
    requestId: crypto.randomUUID(),
    expectedAttempt: 1,
  });
  expect(plain.reason).toBe("Cancelled by operator");
});

test("batchNeedsAction clears superseded merged batches while preserving failed, missing, and ambiguous proofs (AI-2042)", () => {
  const proof = {
    id: 42,
    url: "https://woodpecker.sjer.red/repos/1/pipeline/42",
    urls: ["https://woodpecker.sjer.red/repos/1/pipeline/42"],
    duplicateCount: 0,
    reason: "Main proof",
  };
  expect(
    batchNeedsAction({
      state: "merged",
      mainPipeline: { ...proof, status: "success" },
    }),
  ).toBe(false);
  expect(
    batchNeedsAction({
      state: "merged",
      mainPipeline: { ...proof, status: "superseded" },
    }),
  ).toBe(false);
  expect(
    batchNeedsAction({
      state: "merged",
      mainPipeline: {
        ...proof,
        status: "covered-by-later-main",
        coveredBy: {
          id: 45,
          url: "https://woodpecker.sjer.red/repos/1/pipeline/45",
          commit: "e".repeat(40),
        },
      },
    }),
  ).toBe(false);
  expect(batchNeedsAction({ state: "merged", mainPipeline: undefined })).toBe(
    false,
  );
  for (const statusName of ["failed", "missing", "ambiguous"] as const) {
    expect(
      batchNeedsAction({
        state: "merged",
        mainPipeline: { ...proof, status: statusName },
      }),
      statusName,
    ).toBe(true);
  }
  expect(batchNeedsAction({ state: "needs-action" })).toBe(true);
  expect(batchNeedsAction({ state: "unknown" })).toBe(true);
  expect(batchNeedsAction({ state: "landed" })).toBe(false);
});

test("markCoveredByLaterMain preserves failed mainPipeline evidence and clears needsAction", () => {
  const failedBatch: MergeStatus = {
    ...status,
    state: "merged",
    terminal: true,
    needsAction: true,
    commits: ["d".repeat(40)],
    mainPipeline: {
      id: 42,
      url: "https://woodpecker.sjer.red/repos/1/pipeline/42",
      urls: ["https://woodpecker.sjer.red/repos/1/pipeline/42"],
      duplicateCount: 1,
      status: "failed",
      reason: "Exact main push did not finish successfully (failure)",
    },
  };
  const coveredBy = {
    id: 49,
    url: "https://woodpecker.sjer.red/repos/1/pipeline/49",
    commit: "e".repeat(40),
  };
  const covered = markCoveredByLaterMain(failedBatch, coveredBy);
  expect(batchNeedsAction(covered)).toBe(false);
  expect(covered.mainPipeline).toEqual({
    id: 42,
    url: "https://woodpecker.sjer.red/repos/1/pipeline/42",
    urls: ["https://woodpecker.sjer.red/repos/1/pipeline/42"],
    duplicateCount: 1,
    status: "covered-by-later-main",
    reason:
      "Covered by later green main pipeline #49 (was: Exact main push did not finish successfully (failure))",
    coveredBy,
  });
  expect(() =>
    markCoveredByLaterMain({ ...failedBatch, commits: [] }, coveredBy),
  ).toThrow("Only a merged batch");
  expect(() =>
    markCoveredByLaterMain(
      {
        ...failedBatch,
        mainPipeline: { ...failedBatch.mainPipeline!, status: "ambiguous" },
      },
      coveredBy,
    ),
  ).toThrow("Only a merged batch");
});
