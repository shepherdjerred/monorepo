import * as fc from "fast-check";
import { describe, expect, test } from "vitest";
import type {
  MergeState,
  MergeStatus,
} from "@shepherdjerred/ops-model/merge.ts";
import type {
  MergeTrainMember,
  MergeTrainStatus,
} from "@shepherdjerred/ops-model/merge-train.ts";
import {
  automaticGrouping,
  batchNeedsAction,
  candidateGroup,
  claimSnapshot,
  markCoveredByLaterMain,
  mutate,
  waitSatisfied,
} from "./scheduler.ts";
import { acceptedIsolation, splitForBisect } from "./train-reassemble.ts";

const SEED = 20_270_101;
const NUM_RUNS = 150;

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const SHA_C = "c".repeat(40);

function makeMember(
  index: number,
  status: MergeTrainMember["status"] = "included",
): MergeTrainMember {
  const hex = (index % 16).toString(16);
  return {
    batchId: `MB-${String(index)}`,
    members: [{ pr: 100 + index, headSha: hex.repeat(40) }],
    status,
    expectedTreeSha: SHA_B,
    githubRequestId: `req-${String(index)}`,
    landedCommits: [SHA_C],
  };
}

function makeTrain(
  members: MergeTrainMember[],
  overrides: Partial<MergeTrainStatus> = {},
): MergeTrainStatus {
  return {
    id: "MT-1",
    attempt: 1,
    revision: 1,
    flakeRetries: 0,
    state: "verifying",
    baseSha: SHA_A,
    branchName: "merge-train/MT-1-a1",
    trainSha: SHA_C,
    parentTrainId: null,
    members,
    reason: null,
    terminal: false,
    needsAction: false,
    createdAt: "2026-12-21T10:00:00Z",
    updatedAt: "2026-12-21T10:00:00Z",
    ...overrides,
  };
}

function makeStatus(overrides: Partial<MergeStatus> = {}): MergeStatus {
  return {
    id: "MB-1",
    state: "needs-action",
    members: [{ pr: 1, headSha: SHA_C }],
    mode: "single",
    prepared: { baseSha: SHA_A, treeSha: SHA_B, stackNumber: null },
    attempt: 1,
    revision: 1,
    githubRequestId: "gh-req-1",
    reason: "CI failed",
    terminal: false,
    needsAction: true,
    queuePosition: 1,
    commits: [],
    createdAt: "2026-12-21T10:00:00Z",
    updatedAt: "2026-12-21T10:00:00Z",
    ...overrides,
  };
}

describe("merge train bisection & isolation properties", () => {
  test("splitForBisect partitions members without loss, duplication, or stale execution state", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 2, max: 16 }),
        fc.boolean(),
        fc.option(fc.integer({ min: 0, max: 15 }), { nil: undefined }),
        fc.option(fc.constant("INC-42"), { nil: undefined }),
        (count, hasParent, isolateIndex, incidentId) => {
          const members = Array.from({ length: count }, (_, idx) =>
            makeMember(idx + 1),
          );
          const parent = makeTrain(members, {
            parentTrainId: hasParent ? "MT-0" : null,
            incidentId,
          });
          const isolateBatchId =
            isolateIndex === undefined
              ? undefined
              : members[isolateIndex % count]?.batchId;

          const [left, right] = splitForBisect(parent, members, isolateBatchId);

          // Both halves must be strictly non-empty and partition the input exactly.
          expect(left.members.length).toBeGreaterThanOrEqual(1);
          expect(right.members.length).toBeGreaterThanOrEqual(1);
          expect(left.members.length + right.members.length).toBe(
            members.length,
          );

          const combinedIds = [
            ...left.members.map((m) => m.batchId),
            ...right.members.map((m) => m.batchId),
          ];
          expect(new Set(combinedIds).size).toBe(members.length);
          expect(new Set(combinedIds)).toEqual(
            new Set(members.map((m) => m.batchId)),
          );

          // Every child member must be freshly reset for re-assembly.
          for (const child of [...left.members, ...right.members]) {
            expect(child.status).toBe("included");
            expect(child.expectedTreeSha).toBeNull();
            expect(child.githubRequestId).toBeNull();
            expect(child.landedCommits).toEqual([]);
            expect(child.reason).toBeUndefined();
          }

          // When isolation is not accepted, split must halve deterministically.
          const isolated = acceptedIsolation(parent, members, isolateBatchId);
          if (isolated === undefined) {
            expect(left.members.length).toBe(Math.floor(count / 2));
            expect(right.members.length).toBe(count - Math.floor(count / 2));
          } else {
            expect(right.members).toHaveLength(1);
            expect(right.members[0]?.batchId).toBe(isolated.batchId);
          }
        },
      ),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  test("acceptedIsolation refuses incidents, tiny trains, and non-included targets", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 10 }),
        fc.constantFrom<MergeTrainMember["status"]>(
          "included",
          "evicted_conflict",
          "needs_action",
        ),
        fc.boolean(),
        (count, targetStatus, hasIncident) => {
          const members = Array.from({ length: count }, (_, idx) =>
            makeMember(idx + 1, idx === count - 1 ? targetStatus : "included"),
          );
          const targetId = members.at(-1)?.batchId;
          const parent = makeTrain(members, {
            incidentId: hasIncident ? "INC-1" : undefined,
          });
          const isolated = acceptedIsolation(parent, members, targetId);

          const isEligible =
            targetStatus === "included" && !hasIncident && count >= 3;
          if (isEligible) {
            expect(isolated?.batchId).toBe(targetId);
          } else {
            expect(isolated).toBeUndefined();
          }
        },
      ),
      { seed: SEED + 1, numRuns: NUM_RUNS },
    );
  });
});

describe("merge scheduler state invariants", () => {
  test("retry increments attempt monotonically, clears transient state, and rejects stale attempts", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 500 }),
        fc.array(fc.integer({ min: 1, max: 10_000 }), {
          minLength: 1,
          maxLength: 8,
        }),
        fc.integer({ min: -5, max: 5 }),
        (attempt, rawPrs, delta) => {
          const uniquePrs = [...new Set(rawPrs)];
          const members = uniquePrs.map((pr) => ({ pr, headSha: SHA_C }));
          const status = makeStatus({ attempt, members });

          if (delta !== 0) {
            expect(() =>
              mutate(status, "retry", {
                requestId: "req-stale",
                expectedAttempt: attempt + delta,
              }),
            ).toThrow("Stale attempt");
            return;
          }

          const retried = mutate(status, "retry", {
            requestId: "req-fresh",
            expectedAttempt: attempt,
          });
          expect(retried.state).toBe("queued");
          expect(retried.attempt).toBe(attempt + 1);
          expect(retried.prepared).toBeNull();
          expect(retried.githubRequestId).toBeNull();
          expect(retried.reason).toBeNull();
          expect(retried.members.map((m) => m.pr)).toEqual(uniquePrs);
        },
      ),
      { seed: SEED + 2, numRuns: NUM_RUNS },
    );
  });

  test("cancel refuses all main-owning and terminal states", () => {
    const forbiddenStates: readonly MergeState[] = [
      "dispatching",
      "reconciling",
      "unknown",
      "landed",
      "merged",
      "cancelled",
    ];
    fc.assert(
      fc.property(
        fc.constantFrom(...forbiddenStates),
        fc.integer({ min: 1, max: 100 }),
        (state, attempt) => {
          const terminal =
            state === "landed" || state === "merged" || state === "cancelled";
          const status = makeStatus({ state, attempt, terminal });
          expect(() =>
            mutate(status, "cancel", {
              requestId: "req-cancel",
              expectedAttempt: attempt,
            }),
          ).toThrow();
        },
      ),
      { seed: SEED + 3, numRuns: NUM_RUNS },
    );
  });

  test("markCoveredByLaterMain clears batchNeedsAction and bounds reason length", () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 0, maxLength: 3000 }),
        fc.integer({ min: 1, max: 999_999 }),
        (originalReason, pipelineId) => {
          const failedMerged = makeStatus({
            state: "merged",
            terminal: true,
            commits: [SHA_C],
            mainPipeline: {
              status: "failed",
              id: 1,
              url: "https://woodpecker.sjer.red/repos/1/pipeline/1",
              urls: ["https://woodpecker.sjer.red/repos/1/pipeline/1"],
              reason: originalReason,
              duplicateCount: 0,
            },
          });

          expect(batchNeedsAction(failedMerged)).toBe(true);
          const covered = markCoveredByLaterMain(failedMerged, {
            id: pipelineId,
            url: `https://woodpecker.sjer.red/repos/1/pipeline/${String(pipelineId)}`,
            commit: SHA_B,
          });
          expect(covered.mainPipeline?.status).toBe("covered-by-later-main");
          expect(covered.mainPipeline?.reason.length).toBeLessThanOrEqual(2000);
          expect(batchNeedsAction(covered)).toBe(false);
        },
      ),
      { seed: SEED + 4, numRuns: NUM_RUNS },
    );
  });

  test("candidateGroup respects automaticGrouping min/max bounds and eligibility filters", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            mode: fc.constantFrom<"single" | "atomic" | "automatic">(
              "single",
              "atomic",
              "automatic",
            ),
            state: fc.constantFrom<MergeState>("ready", "queued", "checking"),
            hasIncident: fc.boolean(),
            matchingBase: fc.boolean(),
          }),
          { minLength: 0, maxLength: 20 },
        ),
        (specs) => {
          const items = specs.map((spec, idx) =>
            makeStatus({
              id: `MB-${String(idx + 1)}`,
              mode: spec.mode,
              state: spec.state,
              incidentId: spec.hasIncident ? "INC-9" : undefined,
              prepared: {
                baseSha: spec.matchingBase ? SHA_A : SHA_B,
                treeSha: SHA_C,
                stackNumber: spec.mode === "atomic" ? 1 : null,
              },
            }),
          );
          const eligibleCount = specs.filter(
            (s) =>
              s.mode === "single" &&
              s.state === "ready" &&
              !s.hasIncident &&
              s.matchingBase,
          ).length;

          const group = candidateGroup(items, SHA_A);
          if (eligibleCount < automaticGrouping.minimum) {
            expect(group).toEqual([]);
          } else {
            expect(group.length).toBe(
              Math.min(eligibleCount, automaticGrouping.maximum),
            );
          }
        },
      ),
      { seed: SEED + 5, numRuns: NUM_RUNS },
    );
  });

  test("claimSnapshot and waitSatisfied preserve monotonicity and safety", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 100 }),
        fc.integer({ min: 0, max: 100 }),
        fc.boolean(),
        fc.boolean(),
        (attempt, after, terminal, needsAction) => {
          const status = makeStatus({ attempt, terminal, needsAction });
          const satisfied = waitSatisfied(status, after);
          if (terminal) {
            expect(satisfied).toBe(true);
          } else if (needsAction) {
            expect(satisfied).toBe(attempt > after);
          } else {
            expect(satisfied).toBe(false);
          }

          // Lost dispatch receipt always escalates to unknown before releasing main.
          const lost = claimSnapshot(
            makeStatus({ state: "dispatching" }),
            "reconcile",
          );
          expect(lost.state).toBe("unknown");
        },
      ),
      { seed: SEED + 6, numRuns: NUM_RUNS },
    );
  });
});
