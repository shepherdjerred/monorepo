import { expect, test } from "vitest";
import type { MergeStatus } from "@shepherdjerred/ops-model/merge.ts";
import type { MergeTrainStatus } from "@shepherdjerred/ops-model/merge-train.ts";
import {
  computeThroughputSummary,
  defaultBatch,
  group,
  groupBatchesByTrain,
  matches,
  ownerChipSeverity,
  phaseStatus,
  pipelineNumberFromUrl,
  statusText,
  trainChildrenByParent,
  trainMemberStats,
  trainStateTone,
} from "./queue-model.ts";
import { batchCliCommand } from "./inspector.tsx";
import { mergeSelection } from "./client/selection.ts";

const batch: MergeStatus = {
  id: "MB-123",
  members: [{ pr: 4815, headSha: "a".repeat(40) }],
  state: "queued",
  mode: "single",
  reason: null,
  prepared: null,
  attempt: 1,
  revision: 1,
  githubRequestId: null,
  commits: [],
  terminal: false,
  needsAction: false,
  queuePosition: 1,
  createdAt: "2026-12-01T10:00:00Z",
  updatedAt: "2026-12-01T10:00:00Z",
};

test("the active landing is initially selected, even when blocked work is listed first", () => {
  const active = { ...batch, id: "MB-124", state: "reconciling" as const };
  expect(defaultBatch([batch, active])).toBe("MB-124");
  expect(defaultBatch([batch])).toBe(batch.id);
  expect(defaultBatch([])).toBeNull();
});

test("metadata contributes to search without advancing the frozen batch", () => {
  const pulls = new Map([
    [
      4815,
      { title: "Verify the stack", branch: "merge-ci", authorLogin: "agent" },
    ],
  ]);
  expect(matches(batch, pulls, "#4815 AGENT merge-ci verify")).toBe(true);
  expect(matches(batch, new Map(), "MB-123 4815")).toBe(true);
  expect(matches(batch, new Map(), "merge-ci")).toBe(false);
  expect(phaseStatus(batch, "checks")).toBe("pending");
  expect(
    phaseStatus(
      { ...batch, reason: "Waiting for CI", affectedPr: 4815 },
      "checks",
    ),
  ).toBe("active");
  const blocked = {
    ...batch,
    prepared: {
      baseSha: "a".repeat(40),
      treeSha: "b".repeat(40),
      stackNumber: null,
    },
    state: "needs-action" as const,
  };
  expect(phaseStatus(blocked, "checks")).toBe("attention");
  expect(phaseStatus({ ...batch, state: "unknown" }, "merge")).toBe(
    "attention",
  );
});

test("confirmed landings remain in progress until the exact main proof is available", () => {
  const landed = { ...batch, state: "landed" as const, terminal: true };
  expect(group(landed)).toBe("waiting");
  expect(phaseStatus(landed, "merge")).toBe("done");
  expect(phaseStatus(landed, "main")).toBe("active");
  const merged = { ...landed, state: "merged" as const };
  expect(group(merged)).toBe("attention");
  expect(phaseStatus(merged, "main")).toBe("attention");
  const proof = {
    id: 3,
    url: "https://ci.example.com",
    urls: [],
    duplicateCount: 0,
    reason: "Main publication",
  };
  for (const status of ["missing", "ambiguous", "failed"] as const) {
    expect(
      phaseStatus({ ...merged, mainPipeline: { ...proof, status } }, "main"),
    ).toBe("attention");
    expect(group({ ...merged, mainPipeline: { ...proof, status } })).toBe(
      "attention",
    );
  }
  const superseded = {
    ...merged,
    mainPipeline: { ...proof, status: "superseded" as const },
  };
  expect(group(superseded)).toBe("finished");
  expect(phaseStatus(superseded, "main")).toBe("done");
  const covered = {
    ...merged,
    mainPipeline: {
      ...proof,
      status: "covered-by-later-main" as const,
      coveredBy: {
        id: 10,
        url: "https://ci.example.com/10",
        commit: "e".repeat(40),
      },
    },
  };
  expect(group(covered)).toBe("finished");
  expect(phaseStatus(covered, "main")).toBe("done");
  expect(statusText(covered)).toBe("On main · covered");
  const success = {
    ...merged,
    mainPipeline: { ...proof, status: "success" as const },
  };
  expect(group(success)).toBe("finished");
  expect(phaseStatus(success, "main")).toBe("done");
  for (const phase of ["checks", "merge", "main"] as const)
    expect(phaseStatus({ ...batch, state: "cancelled" }, phase)).toBe(
      "cancelled",
    );
});

test("owner chip severity and search reflect active, blocked, and autopilot ownership", () => {
  expect(ownerChipSeverity("active", false)).toBe("info");
  expect(ownerChipSeverity("active", true)).toBe("info");
  expect(ownerChipSeverity("blocked", false)).toBe("warning");
  expect(ownerChipSeverity("blocked", true)).toBe("warning");
  expect(ownerChipSeverity("unowned", false)).toBe("warning");
  expect(ownerChipSeverity("unowned", true)).toBe("error");

  const activeOwner = {
    kind: "active" as const,
    label: "macbook / monorepo",
    agentKey: "claude-code:sess-01",
  };
  const unowned = {
    kind: "unowned" as const,
    label: "Unowned (autopilot)",
  };
  expect(matches(batch, new Map(), "macbook monorepo", activeOwner)).toBe(true);
  expect(matches(batch, new Map(), "sess-01", activeOwner)).toBe(true);
  expect(matches(batch, new Map(), "autopilot", unowned)).toBe(true);
  expect(matches(batch, new Map(), "autopilot", activeOwner)).toBe(false);
});

test("merge train grouping, stats, bisection lineage, and throughput summaries", () => {
  const b1: MergeStatus = { ...batch, id: "MB-1", trainId: "MT-7" };
  const b2: MergeStatus = { ...batch, id: "MB-2" };
  const b3: MergeStatus = { ...batch, id: "MB-3", trainId: "MT-7" };
  const mergedRecent: MergeStatus = {
    ...batch,
    id: "MB-4",
    state: "merged",
    terminal: true,
    members: [
      { pr: 4820, headSha: "b".repeat(40) },
      { pr: 4821, headSha: "c".repeat(40) },
    ],
    landedAt: "2026-12-22T19:30:00Z",
    updatedAt: "2026-12-22T19:35:00Z",
  };

  expect(matches(b1, new Map(), "MT-7")).toBe(true);
  expect(groupBatchesByTrain([b1, b2, b3])).toEqual([
    { kind: "train", trainId: "MT-7", batches: [b1, b3] },
    { kind: "standalone", batch: b2 },
  ]);

  const baseTrain: MergeTrainStatus = {
    id: "MT-5",
    attempt: 1,
    revision: 2,
    flakeRetries: 0,
    state: "bisected",
    baseSha: "a".repeat(40),
    branchName: "merge-train/MT-5-a1",
    trainSha: "b".repeat(40),
    parentTrainId: null,
    pipelineUrl: "https://woodpecker.sjer.red/repos/1/pipeline/29500",
    members: [
      {
        batchId: "MB-1",
        members: [{ pr: 4815, headSha: "a".repeat(40) }],
        status: "bisected",
        expectedTreeSha: "c".repeat(40),
        githubRequestId: null,
        landedCommits: [],
      },
      {
        batchId: "MB-2",
        members: [{ pr: 4816, headSha: "d".repeat(40) }],
        status: "evicted_conflict",
        expectedTreeSha: null,
        reason: "conflict",
        githubRequestId: null,
        landedCommits: [],
      },
    ],
    reason: "Bisected",
    terminal: true,
    needsAction: false,
    createdAt: "2026-12-22T18:00:00Z",
    updatedAt: "2026-12-22T18:10:00Z",
  };
  const childTrain: MergeTrainStatus = {
    ...baseTrain,
    id: "MT-7",
    state: "verifying",
    terminal: false,
    parentTrainId: "MT-5",
    members: [
      {
        batchId: "MB-1",
        members: [
          { pr: 4815, headSha: "a".repeat(40) },
          { pr: 4818, headSha: "e".repeat(40) },
        ],
        status: "included",
        expectedTreeSha: "c".repeat(40),
        githubRequestId: null,
        landedCommits: [],
      },
    ],
  };

  expect(trainStateTone("merged")).toBe("ok");
  expect(trainStateTone("bisected")).toBe("warn");
  expect(trainStateTone("failed")).toBe("bad");
  expect(trainStateTone("verifying")).toBe("active");
  expect(pipelineNumberFromUrl(baseTrain.pipelineUrl)).toBe("29500");
  expect(trainMemberStats(baseTrain)).toMatchObject({
    includedBatches: 1,
    evictedBatches: 1,
    prCount: 2,
    prsSummary: "#4815, #4816",
  });
  expect(
    trainChildrenByParent([baseTrain, childTrain])
      .get("MT-5")
      ?.map((t) => t.id),
  ).toEqual(["MT-7"]);

  const throughput = computeThroughputSummary(
    [b1, b2, mergedRecent],
    [baseTrain, childTrain],
    Date.parse("2026-12-22T20:00:00Z"),
  );
  expect(throughput).toMatchObject({
    activeTrainCount: 1,
    activeTrainBatchDepth: 1,
    activeTrainPrDepth: 2,
    queuedBatchCount: 2,
    mergedPrsLast1h: 2,
    prsPerHour: 2,
    windowLabel: "1h",
  });
});

test("deep-link selection parses MB-N and MT-N query params and preserves unrelated params", () => {
  expect(mergeSelection.parse("?selected=MB-42")).toEqual({
    kind: "batch",
    id: "MB-42",
  });
  expect(mergeSelection.parse("?selected=mb-7")).toEqual({
    kind: "batch",
    id: "MB-7",
  });
  expect(mergeSelection.parse("?selected=MT-19")).toEqual({
    kind: "train",
    id: "MT-19",
  });
  expect(mergeSelection.parse("?foo=bar&selected=mt-3")).toEqual({
    kind: "train",
    id: "MT-3",
  });
  expect(mergeSelection.parse("")).toBeNull();
  expect(mergeSelection.parse("?selected=")).toBeNull();
  expect(mergeSelection.parse("?selected=MB-0")).toBeNull();
  expect(mergeSelection.parse("?selected=MT-0")).toBeNull();
  expect(mergeSelection.parse("?selected=SEC-12")).toBeNull();

  expect(mergeSelection.formatSearch("", "MB-42")).toBe("?selected=MB-42");
  expect(mergeSelection.formatSearch("?foo=1&selected=MB-42", "MT-9")).toBe(
    "?foo=1&selected=MT-9",
  );
  expect(mergeSelection.formatSearch("?foo=1&selected=MT-9", null)).toBe(
    "?foo=1",
  );
  expect(mergeSelection.formatSearch("?selected=MT-9", null)).toBe("");
});

test("batchCliCommand selects wait for active batches and status for terminal or needs-action batches", () => {
  expect(batchCliCommand(batch)).toEqual({
    command: "toolkit merge wait MB-123",
    label: "Copy wait command",
  });
  expect(batchCliCommand({ ...batch, state: "checking" })).toEqual({
    command: "toolkit merge wait MB-123",
    label: "Copy wait command",
  });
  expect(
    batchCliCommand({ ...batch, state: "needs-action", needsAction: true }),
  ).toEqual({
    command: "toolkit merge status MB-123",
    label: "Copy status command",
  });
  expect(
    batchCliCommand({ ...batch, state: "merged", terminal: true }),
  ).toEqual({
    command: "toolkit merge status MB-123",
    label: "Copy status command",
  });
  expect(
    batchCliCommand({ ...batch, state: "cancelled", terminal: true }),
  ).toEqual({
    command: "toolkit merge status MB-123",
    label: "Copy status command",
  });
});
