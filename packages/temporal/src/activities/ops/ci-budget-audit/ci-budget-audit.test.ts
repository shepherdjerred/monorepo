import { ApplicationFailure } from "@temporalio/common";
import { TRPCClientError } from "@trpc/client";
import { describe, expect, test } from "vitest";
import { createCiBudgetAuditActivities } from "./activities.ts";
import { collectCiBudgetAuditData } from "./collect.ts";
import {
  compactVerifyDiagnosticsForAudit,
  type CiBudgetDiagnosticsStore,
} from "./diagnostics-s3.ts";
import {
  evaluateCiBudgets,
  evaluateHotNonCodeFiles,
  evaluateMergeTrainStats,
  evaluateSiblingLanes,
  evaluateSlowVerifyTasks,
  evaluateTruncatedLogs,
  isoWeekKey,
} from "./evaluate.ts";
import {
  deriveHotNonCodeFiles,
  isNonCodeDocOrTestFile,
  mergeTimeIntervalsMs,
} from "./hot-files.ts";
import {
  budgetDedupeKey,
  budgetIssueMarker,
  budgetWeekMarker,
  hasBudgetWeekMarker,
} from "./markdown.ts";
import {
  syncBreachesToTracker,
  type CiBudgetTracker,
  type OpenBudgetIssue,
} from "./tracker.ts";
import type { CiBudgetAuditInput, VerifyRunDiagnostic } from "./types.ts";
import { parseTrainMemberPrs, type CiBudgetFetch } from "./woodpecker.ts";
import { countWoodpeckerLogLines } from "./woodpecker-logs.ts";

const WINDOW_START = "2026-12-14T16:00:00.000Z";
const WINDOW_END = "2026-12-21T16:00:00.000Z";

function cleanInput(
  overrides: Partial<CiBudgetAuditInput> = {},
): CiBudgetAuditInput {
  return {
    windowStartIso: WINDOW_START,
    windowEndIso: WINDOW_END,
    windowDays: 7,
    verifyRuns: [],
    laneRuns: [],
    stepLogs: [],
    mergeTrain: { mergedPrCount: 0, trainRuns: [] },
    ...overrides,
  };
}

function makeVerifyRun(
  pipeline: number,
  startedAtMs: number,
  tasks: VerifyRunDiagnostic["tasks"],
  globalTrackedInputHashes: Readonly<Record<string, string>> = {},
): VerifyRunDiagnostic {
  return {
    pipeline,
    commit: String(pipeline).padStart(40, "a"),
    startedAtMs,
    globalTrackedInputHashes,
    tasks,
  };
}

function makeHotDocVerifyRun(
  pipeline: number,
  startedAtMs: number,
  docHash: string,
): VerifyRunDiagnostic {
  return makeVerifyRun(pipeline, startedAtMs, [
    {
      taskId: "@shepherdjerred/core#build",
      status: "MISS",
      durationSeconds: 1200,
      dependencies: [],
      trackedInputHashes: { "README.md": docHash },
    },
    {
      taskId: "@shepherdjerred/app#test:ci",
      status: "MISS",
      durationSeconds: 2400,
      dependencies: ["@shepherdjerred/core#build"],
      trackedInputHashes: { "src/app.test.ts": "stable-hash" },
    },
  ]);
}

function trpcError(code: "FORBIDDEN" | "BAD_REQUEST", message: string) {
  return new TRPCClientError(message, {
    result: {
      error: {
        code: code === "FORBIDDEN" ? -32_003 : -32_600,
        message,
        data: { code },
      },
    },
  });
}

describe("pure helpers", () => {
  test("computes deterministic UTC ISO week keys across year boundaries", () => {
    expect(isoWeekKey("2026-12-21T16:00:00.000Z")).toBe("2026-W52");
    expect(isoWeekKey("2026-01-01T12:00:00.000Z")).toBe("2026-W01");
    expect(isoWeekKey("2027-01-01T12:00:00.000Z")).toBe("2026-W53");
    expect(() => isoWeekKey("not-a-date")).toThrow("Invalid ISO timestamp");
  });

  test("identifies tracked non-code/doc/test paths accurately", () => {
    expect(isNonCodeDocOrTestFile("README.md")).toBe(true);
    expect(isNonCodeDocOrTestFile("packages/temporal/AGENTS.md")).toBe(true);
    expect(isNonCodeDocOrTestFile("./CLAUDE.md")).toBe(true);
    expect(isNonCodeDocOrTestFile("packages/foo/src/bar.test.ts")).toBe(true);
    expect(isNonCodeDocOrTestFile("packages/foo/src/bar.browser.test.ts")).toBe(
      true,
    );
    expect(isNonCodeDocOrTestFile("packages/foo/src/bar.ts")).toBe(false);
    expect(isNonCodeDocOrTestFile("packages/foo/docs/guide.md")).toBe(false);
    expect(isNonCodeDocOrTestFile("packages/foo/src/README.md.bak")).toBe(
      false,
    );
  });

  test("merges overlapping time intervals without double-counting", () => {
    const total = mergeTimeIntervalsMs([
      { startMs: 0, endMs: 1_800_000 },
      { startMs: 900_000, endMs: 3_600_000 },
      { startMs: 7_200_000, endMs: 9_000_000 },
      { startMs: 5000, endMs: 5000 },
    ]);
    expect(total).toBe(5_400_000);
  });
});

describe("Budget 1: slow verify tasks", () => {
  test("flags tasks with p50 > 180s across >= 3 uncached MISS runs and ignores HITs or <3 runs", () => {
    const runs = [
      makeVerifyRun(101, 1000, [
        {
          taskId: "@shepherdjerred/slow#test:ci",
          status: "MISS",
          durationSeconds: 185,
          dependencies: [],
          trackedInputHashes: {},
        },
        {
          taskId: "@shepherdjerred/exact#test:ci",
          status: "MISS",
          durationSeconds: 180,
          dependencies: [],
          trackedInputHashes: {},
        },
        {
          taskId: "@shepherdjerred/rare#test:ci",
          status: "MISS",
          durationSeconds: 400,
          dependencies: [],
          trackedInputHashes: {},
        },
        {
          taskId: "@shepherdjerred/cached#test:ci",
          status: "HIT",
          durationSeconds: 500,
          dependencies: [],
          trackedInputHashes: {},
        },
      ]),
      makeVerifyRun(102, 2000, [
        {
          taskId: "@shepherdjerred/slow#test:ci",
          status: "MISS",
          durationSeconds: 210,
          dependencies: [],
          trackedInputHashes: {},
        },
        {
          taskId: "@shepherdjerred/exact#test:ci",
          status: "MISS",
          durationSeconds: 180,
          dependencies: [],
          trackedInputHashes: {},
        },
        {
          taskId: "@shepherdjerred/rare#test:ci",
          status: "MISS",
          durationSeconds: 410,
          dependencies: [],
          trackedInputHashes: {},
        },
      ]),
      makeVerifyRun(103, 3000, [
        {
          taskId: "@shepherdjerred/slow#test:ci",
          status: "MISS",
          durationSeconds: 240,
          dependencies: [],
          trackedInputHashes: {},
        },
        {
          taskId: "@shepherdjerred/exact#test:ci",
          status: "MISS",
          durationSeconds: 180,
          dependencies: [],
          trackedInputHashes: {},
        },
      ]),
    ];

    const offenders = evaluateSlowVerifyTasks(runs);
    expect(offenders).toHaveLength(1);
    expect(offenders[0]).toMatchObject({
      taskId: "@shepherdjerred/slow#test:ci",
      runs: 3,
      p50Seconds: 210,
      maxSeconds: 240,
    });
  });
});

describe("Budget 2: hot non-code / doc / test files", () => {
  test("derives transitive invalidation CPU-minutes/week from diagnostics inputHashes", () => {
    // Each edit to @shepherdjerred/core/README.md reaches both tasks: (1200 + 2400)/60 = 60 CPU-min/edit.
    // 3 transitions in a 7-day window => 180 CPU-min/week (> 150 threshold).
    const runs = [
      makeHotDocVerifyRun(1, 1000, "h1"),
      makeHotDocVerifyRun(2, 2000, "h2"),
      makeHotDocVerifyRun(3, 3000, "h3"),
      makeHotDocVerifyRun(4, 4000, "h4"),
    ];

    const derived = deriveHotNonCodeFiles(runs, 7);
    expect(derived).toEqual([
      {
        file: "@shepherdjerred/core/README.md",
        invalidations: 3,
        affectedTasks: 2,
        cpuMinutesPerEdit: 60,
        weeklyCpuMinutes: 180,
      },
    ]);

    const offenders = evaluateHotNonCodeFiles({
      verifyRuns: runs,
      windowDays: 7,
    });
    expect(offenders).toHaveLength(1);
    expect(offenders[0]?.file).toBe("@shepherdjerred/core/README.md");
  });

  test("enforces exact 150 CPU-min threshold and filters out non-doc/non-test source files", () => {
    const offenders = evaluateHotNonCodeFiles({
      verifyRuns: [],
      windowDays: 7,
      hotNonCodeFiles: [
        {
          file: "packages/foo/src/server.ts",
          invalidations: 20,
          affectedTasks: 50,
          cpuMinutesPerEdit: 30,
          weeklyCpuMinutes: 600,
        },
        {
          file: "AGENTS.md",
          invalidations: 5,
          affectedTasks: 10,
          cpuMinutesPerEdit: 30,
          weeklyCpuMinutes: 150,
        },
        {
          file: "packages/temporal/src/foo.test.ts",
          invalidations: 6,
          affectedTasks: 12,
          cpuMinutesPerEdit: 26,
          weeklyCpuMinutes: 156,
        },
      ],
    });
    expect(offenders.map((entry) => entry.file)).toEqual([
      "packages/temporal/src/foo.test.ts",
    ]);
  });
});

describe("Budget 3: sibling lanes outrunning verify", () => {
  test("flags lanes whose p50 exceeds verify p50 by > 20% across >= 3 runs", () => {
    const laneRuns = [
      {
        pipeline: 1,
        lane: "verify",
        durationSeconds: 290,
        kind: "pr" as const,
      },
      {
        pipeline: 2,
        lane: "verify",
        durationSeconds: 300,
        kind: "pr" as const,
      },
      {
        pipeline: 3,
        lane: "verify",
        durationSeconds: 310,
        kind: "pr" as const,
      },
      {
        pipeline: 1,
        lane: "playwright-apps-e2e",
        durationSeconds: 360,
        kind: "pr" as const,
      },
      {
        pipeline: 2,
        lane: "playwright-apps-e2e",
        durationSeconds: 360,
        kind: "pr" as const,
      },
      {
        pipeline: 3,
        lane: "playwright-apps-e2e",
        durationSeconds: 360,
        kind: "pr" as const,
      },
      {
        pipeline: 1,
        lane: "scout-design-audit-app",
        durationSeconds: 400,
        kind: "merge-train" as const,
      },
      {
        pipeline: 2,
        lane: "scout-design-audit-app",
        durationSeconds: 420,
        kind: "merge-train" as const,
      },
      {
        pipeline: 3,
        lane: "scout-design-audit-app",
        durationSeconds: 450,
        kind: "merge-train" as const,
      },
      {
        pipeline: 1,
        lane: "playwright-media-e2e",
        durationSeconds: 600,
        kind: "pr" as const,
      },
      {
        pipeline: 2,
        lane: "playwright-media-e2e",
        durationSeconds: 620,
        kind: "pr" as const,
      },
      {
        pipeline: 1,
        lane: "ci-complete",
        durationSeconds: 500,
        kind: "pr" as const,
      },
      {
        pipeline: 2,
        lane: "ci-complete",
        durationSeconds: 500,
        kind: "pr" as const,
      },
      {
        pipeline: 3,
        lane: "ci-complete",
        durationSeconds: 500,
        kind: "pr" as const,
      },
    ];

    const result = evaluateSiblingLanes(laneRuns);
    expect(result.verifyP50Seconds).toBe(300);
    expect(result.offenders).toHaveLength(1);
    expect(result.offenders[0]).toMatchObject({
      lane: "scout-design-audit-app",
      runs: 3,
      p50Seconds: 420,
      verifyP50Seconds: 300,
    });
    expect(result.offenders[0]?.excessRatio).toBeCloseTo(0.4, 5);
  });
});

describe("Budget 4: truncated CI logs", () => {
  test("aggregates steps exceeding 4,500 lines and ignores exact 4,500", () => {
    const offenders = evaluateTruncatedLogs([
      {
        pipeline: 100,
        pipelineUrl: "https://woodpecker.sjer.red/repos/1/pipeline/100/2",
        workflow: "verify",
        stepName: "verify",
        lineCount: 4500,
      },
      {
        pipeline: 101,
        pipelineUrl: "https://woodpecker.sjer.red/repos/1/pipeline/101/2",
        workflow: "playwright-e2e",
        stepName: "playwright-e2e",
        lineCount: 4820,
      },
      {
        pipeline: 102,
        pipelineUrl: "https://woodpecker.sjer.red/repos/1/pipeline/102/2",
        workflow: "playwright-e2e",
        stepName: "playwright-e2e",
        lineCount: 5510,
      },
    ]);
    expect(offenders).toEqual([
      {
        workflow: "playwright-e2e",
        stepName: "playwright-e2e",
        maxLineCount: 5510,
        breachingRuns: 2,
        worstPipeline: 102,
        worstPipelineUrl: "https://woodpecker.sjer.red/repos/1/pipeline/102/2",
      },
    ]);
  });
});

describe("Budget 5: Merge Train throughput and waste regression", () => {
  const hour = 3_600_000;

  test("skips evaluation when fewer than 10 PRs merged in the 7-day window", () => {
    const result = evaluateMergeTrainStats({
      mergedPrCount: 9,
      trainRuns: [
        {
          pipeline: 1,
          trainId: "MT-1",
          attempt: 1,
          startedAtMs: 0,
          finishedAtMs: 4 * hour,
          verifyDurationSeconds: 12 * 3600,
          merged: false,
        },
      ],
    });
    expect(result.regression).toBeNull();
  });

  test("passes at exact 4 PRs/hr throughput and 1 hr/PR waste", () => {
    const result = evaluateMergeTrainStats({
      mergedPrCount: 12,
      trainRuns: [
        {
          pipeline: 1,
          trainId: "MT-1",
          attempt: 1,
          startedAtMs: 0,
          finishedAtMs: 3 * hour,
          verifyDurationSeconds: 12 * 3600,
          merged: false,
        },
      ],
    });
    expect(result.throughputPrsPerHour).toBeCloseTo(4, 5);
    expect(result.wastedVerifyHoursPerPr).toBeCloseTo(1, 5);
    expect(result.regression).toBeNull();
  });

  test("flags throughput < 4 PRs/hr and/or non-merged verify waste > 1 hr/PR", () => {
    const result = evaluateMergeTrainStats({
      mergedPrCount: 10,
      trainRuns: [
        {
          pipeline: 1,
          trainId: "MT-1",
          attempt: 1,
          startedAtMs: 0,
          finishedAtMs: 2 * hour,
          verifyDurationSeconds: 6 * 3600,
          merged: false,
        },
        {
          pipeline: 2,
          trainId: "MT-2",
          attempt: 1,
          startedAtMs: 1 * hour,
          finishedAtMs: 3 * hour,
          verifyDurationSeconds: 6 * 3600,
          merged: false,
        },
      ],
    });
    expect(result.activeWindowHours).toBeCloseTo(3, 5);
    expect(result.regression).toMatchObject({
      mergedPrCount: 10,
      throughputBreached: true,
      wasteBreached: true,
    });
    expect(result.regression?.wastedVerifyHoursPerPr).toBeCloseTo(1.2, 5);
  });
});

describe("evaluateCiBudgets end-to-end and markdown formatting", () => {
  test("produces zero breaches and clean report when all 5 budgets pass", () => {
    const evaluation = evaluateCiBudgets(cleanInput());
    expect(evaluation.breaches).toEqual([]);
    expect(evaluation.reportMarkdown).toContain(
      "All 5 CI health budgets passed",
    );
  });

  test("formats deterministic markdown evidence tables and dedupe markers for all 5 breaches", () => {
    const hour = 3_600_000;
    const evaluation = evaluateCiBudgets(
      cleanInput({
        verifyRuns: [1, 2, 3].map((pipeline) =>
          makeVerifyRun(pipeline, pipeline * 1000, [
            {
              taskId: "@shepherdjerred/big#test:ci",
              status: "MISS",
              durationSeconds: 240,
              dependencies: [],
              trackedInputHashes: {},
            },
          ]),
        ),
        hotNonCodeFiles: [
          {
            file: "packages/temporal/AGENTS.md",
            invalidations: 6,
            affectedTasks: 18,
            cpuMinutesPerEdit: 35,
            weeklyCpuMinutes: 210,
          },
        ],
        laneRuns: [
          { pipeline: 1, lane: "verify", durationSeconds: 300, kind: "pr" },
          { pipeline: 2, lane: "verify", durationSeconds: 300, kind: "pr" },
          { pipeline: 3, lane: "verify", durationSeconds: 300, kind: "pr" },
          {
            pipeline: 1,
            lane: "scout-design-audit-web",
            durationSeconds: 450,
            kind: "merge-train",
          },
          {
            pipeline: 2,
            lane: "scout-design-audit-web",
            durationSeconds: 460,
            kind: "merge-train",
          },
          {
            pipeline: 3,
            lane: "scout-design-audit-web",
            durationSeconds: 470,
            kind: "merge-train",
          },
        ],
        stepLogs: [
          {
            pipeline: 30_110,
            pipelineUrl: "https://woodpecker.sjer.red/repos/1/pipeline/30110/4",
            workflow: "verify",
            stepName: "verify",
            lineCount: 5120,
          },
        ],
        mergeTrain: {
          mergedPrCount: 12,
          trainRuns: [
            {
              pipeline: 30_101,
              trainId: "MT-101",
              attempt: 1,
              startedAtMs: 0,
              finishedAtMs: 4 * hour,
              verifyDurationSeconds: 15 * 3600,
              merged: false,
            },
          ],
        },
      }),
    );

    expect(evaluation.breaches).toHaveLength(5);
    for (const breach of evaluation.breaches) {
      expect(breach.title).toMatch(/^\[ci-budget\] /u);
      expect(breach.evidenceTableMarkdown).toContain("| --- |");
      expect(breach.issueBodyMarkdown).toContain(
        budgetIssueMarker(breach.dedupeKey),
      );
      expect(breach.issueBodyMarkdown).toContain(
        budgetWeekMarker(breach.dedupeKey, "2026-W52"),
      );
      expect(breach.weeklyCommentMarkdown).toContain(
        budgetWeekMarker(breach.dedupeKey, "2026-W52"),
      );
    }
    expect(evaluation.reportMarkdown).toContain(
      "# Weekly CI Budget Audit (2026-W52)",
    );
    expect(evaluation.reportMarkdown).toContain("@shepherdjerred/big#test:ci");
    expect(evaluation.reportMarkdown).toContain("packages/temporal/AGENTS.md");
    expect(evaluation.reportMarkdown).toContain("scout-design-audit-web");
    expect(evaluation.reportMarkdown).toContain("5,120");
    expect(evaluation.reportMarkdown).toContain("Merge Train");
  });
});

function createFakeTracker(initialIssues: OpenBudgetIssue[] = []) {
  const issues: OpenBudgetIssue[] = [...initialIssues];
  const comments = new Map<string, string[]>();
  const votes: { identifier: string; note: string }[] = [];
  let nextNumber = 2100;
  let calls = 0;

  const tracker: CiBudgetTracker = {
    listOpenBudgetIssues() {
      calls += 1;
      return Promise.resolve([...issues]);
    },
    listCommentBodies(identifier) {
      calls += 1;
      return Promise.resolve([...(comments.get(identifier) ?? [])]);
    },
    createIssue(input) {
      calls += 1;
      const number = nextNumber;
      nextNumber += 1;
      const identifier = `AI-${String(number)}`;
      issues.push({
        identifier,
        number,
        title: input.title,
        description: input.description,
      });
      return Promise.resolve(identifier);
    },
    upvoteIssue(identifier, note) {
      calls += 1;
      votes.push({ identifier, note });
      return Promise.resolve();
    },
    commentOnIssue(identifier, body) {
      calls += 1;
      comments.set(identifier, [...(comments.get(identifier) ?? []), body]);
      return Promise.resolve();
    },
  };

  return { tracker, issues, comments, votes, callCount: () => calls };
}

describe("idempotent Tracker sync", () => {
  test("creates zero Tracker traffic when zero breaches occur", async () => {
    const fake = createFakeTracker();
    const evaluation = evaluateCiBudgets(cleanInput());
    const result = await syncBreachesToTracker(fake.tracker, evaluation);
    expect(result).toEqual({ trackerWritesPaused: false, actions: [] });
    expect(fake.callCount()).toBe(0);
  });

  test("creates once, deduplicates retries in the same week, and comments again next week", async () => {
    const fake = createFakeTracker();
    const week1Eval = evaluateCiBudgets(
      cleanInput({
        windowStartIso: "2026-12-14T16:00:00.000Z",
        windowEndIso: "2026-12-21T16:00:00.000Z",
        stepLogs: [
          {
            pipeline: 30_110,
            pipelineUrl: "https://woodpecker.sjer.red/repos/1/pipeline/30110/4",
            workflow: "verify",
            stepName: "verify",
            lineCount: 4900,
          },
        ],
      }),
    );

    const first = await syncBreachesToTracker(fake.tracker, week1Eval);
    expect(first.actions).toEqual([
      {
        category: "truncated-ci-logs",
        dedupeKey: budgetDedupeKey("truncated-ci-logs"),
        action: "created",
        issue: "AI-2100",
      },
    ]);
    expect(fake.issues).toHaveLength(1);

    const retry = await syncBreachesToTracker(fake.tracker, week1Eval);
    expect(retry.actions).toEqual([
      {
        category: "truncated-ci-logs",
        dedupeKey: budgetDedupeKey("truncated-ci-logs"),
        action: "upvoted-already-commented-this-week",
        issue: "AI-2100",
      },
    ]);
    expect(fake.comments.get("AI-2100") ?? []).toHaveLength(0);

    const existing = fake.issues[0];
    if (existing !== undefined) {
      fake.issues[0] = { ...existing, title: "Renamed by human: noisy logs" };
    }
    const week2Eval = evaluateCiBudgets(
      cleanInput({
        windowStartIso: "2026-12-21T16:00:00.000Z",
        windowEndIso: "2026-12-28T16:00:00.000Z",
        stepLogs: [
          {
            pipeline: 30_220,
            pipelineUrl: "https://woodpecker.sjer.red/repos/1/pipeline/30220/4",
            workflow: "verify",
            stepName: "verify",
            lineCount: 5200,
          },
        ],
      }),
    );
    const week2 = await syncBreachesToTracker(fake.tracker, week2Eval);
    expect(week2.actions).toEqual([
      {
        category: "truncated-ci-logs",
        dedupeKey: budgetDedupeKey("truncated-ci-logs"),
        action: "upvoted-and-commented",
        issue: "AI-2100",
      },
    ]);
    const posted = fake.comments.get("AI-2100") ?? [];
    expect(posted).toHaveLength(1);
    expect(
      hasBudgetWeekMarker(
        posted,
        budgetDedupeKey("truncated-ci-logs"),
        "2026-W53",
      ),
    ).toBe(true);
    expect(fake.votes).toHaveLength(2);
  });

  test("records paused outcome on Tracker write freeze and fails non-retryably on BAD_REQUEST", async () => {
    const evaluation = evaluateCiBudgets(
      cleanInput({
        stepLogs: [
          {
            pipeline: 30_110,
            pipelineUrl: "https://woodpecker.sjer.red/repos/1/pipeline/30110/4",
            workflow: "verify",
            stepName: "verify",
            lineCount: 4900,
          },
        ],
      }),
    );

    const pausedTracker: CiBudgetTracker = {
      listOpenBudgetIssues: () => Promise.resolve([]),
      listCommentBodies: () => Promise.resolve([]),
      createIssue: () =>
        Promise.reject(trpcError("FORBIDDEN", "Tracker writes are paused")),
      upvoteIssue: () => Promise.resolve(),
      commentOnIssue: () => Promise.resolve(),
    };
    const paused = await syncBreachesToTracker(pausedTracker, evaluation);
    expect(paused.trackerWritesPaused).toBe(true);
    expect(paused.actions[0]?.action).toBe("paused");

    const badContractTracker: CiBudgetTracker = {
      ...pausedTracker,
      createIssue: () =>
        Promise.reject(trpcError("BAD_REQUEST", "Unknown projectSlug")),
    };
    await expect(
      syncBreachesToTracker(badContractTracker, evaluation),
    ).rejects.toBeInstanceOf(ApplicationFailure);
  });
});

describe("diagnostic and log parsers", () => {
  test("parses Woodpecker log lines, Merge Train trailers, and compacts diagnostics cleanly", () => {
    expect(
      countWoodpeckerLogLines([
        { line: 0, data: Buffer.from("line 1\nline 2\n").toString("base64") },
        { line: 1, data: Buffer.from("line 3").toString("base64") },
        { line: 2, data: null },
      ]),
    ).toBe(4);
    expect(
      parseTrainMemberPrs(
        [
          "merge-train(MT-110): verify 2 PR(s) onto abcdef1234",
          "",
          `Member-PR: #6786@${"a".repeat(40)}`,
          `Member-PR: #6794@${"b".repeat(40)}`,
        ].join("\n"),
      ),
    ).toEqual([6786, 6794]);

    const compact = compactVerifyDiagnosticsForAudit({
      pipeline: "30110",
      commit: "c".repeat(40),
      startedAt: 1_700_000_000_000,
      turbo: [
        {
          globalInputHashes: {
            "AGENTS.md": "g1",
            "tsconfig.base.json": "ignored",
          },
          tasks: [
            {
              taskId: "@shepherdjerred/temporal#test:ci",
              cache: { status: "MISS" },
              dependencies: ["@shepherdjerred/ops-model#build"],
              inputHashes: {
                "README.md": "r1",
                "src/worker.ts": "ignored",
                "src/worker.test.ts": "t1",
              },
              execution: { startTime: 1000, endTime: 196_000 },
            },
          ],
        },
      ],
    });
    expect(compact).toEqual({
      pipeline: 30_110,
      commit: "c".repeat(40),
      startedAtMs: 1_700_000_000_000,
      globalTrackedInputHashes: { "AGENTS.md": "g1" },
      tasks: [
        {
          taskId: "@shepherdjerred/temporal#test:ci",
          status: "MISS",
          durationSeconds: 195,
          dependencies: ["@shepherdjerred/ops-model#build"],
          trackedInputHashes: {
            "README.md": "r1",
            "src/worker.test.ts": "t1",
          },
        },
      ],
    });
  });
});

function createFakeWoodpeckerFetch(runSec: number): CiBudgetFetch {
  return (input) => {
    const url = new URL(
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url,
    );
    if (url.pathname === "/api/repos/1/pipelines") {
      return Promise.resolve(
        Response.json([
          {
            number: 30_110,
            status: "success",
            commit: "a".repeat(40),
            message: `merge-train(MT-100): verify 1 PR(s)\n\nMember-PR: #6700@${"d".repeat(40)}`,
            event: "push",
            branch: "merge-train/MT-100-a1",
            ref: "refs/heads/merge-train/MT-100-a1",
            pr_draft: false,
            created: runSec,
            started: runSec,
            finished: runSec + 600,
          },
        ]),
      );
    }
    if (url.pathname === "/api/repos/1/pipelines/30110") {
      return Promise.resolve(
        Response.json({
          number: 30_110,
          status: "success",
          commit: "a".repeat(40),
          message: `merge-train(MT-100): verify 1 PR(s)\n\nMember-PR: #6700@${"d".repeat(40)}`,
          event: "push",
          branch: "merge-train/MT-100-a1",
          ref: "refs/heads/merge-train/MT-100-a1",
          pr_draft: false,
          created: runSec,
          started: runSec,
          finished: runSec + 600,
          workflows: [
            {
              name: "verify",
              state: "success",
              started: runSec,
              finished: runSec + 300,
              children: [
                {
                  id: 9001,
                  pid: 2,
                  name: "verify",
                  state: "success",
                  type: "commands",
                },
              ],
            },
          ],
        }),
      );
    }
    if (url.pathname === "/api/repos/1/logs/30110/9001") {
      return Promise.resolve(
        Response.json([
          { line: 0, data: Buffer.from("ok\n").toString("base64") },
        ]),
      );
    }
    return Promise.resolve(new Response("Not Found", { status: 404 }));
  };
}

describe("collectors and activity wiring", () => {
  test("collects 7-day Woodpecker + SeaweedFS + GitHub data and runs activity end-to-end", async () => {
    const now = new Date("2026-12-21T16:00:00.000Z");
    const runSec = Math.floor(now.getTime() / 1000) - 3600;
    const diagJson = JSON.stringify({
      pipeline: "30110",
      commit: "a".repeat(40),
      startedAt: runSec * 1000,
      turbo: [
        {
          tasks: [
            {
              taskId: "@shepherdjerred/temporal#lint",
              cache: { status: "MISS" },
              dependencies: [],
              execution: { startTime: 0, endTime: 40_000 },
            },
          ],
        },
      ],
    });
    const fakeStore: CiBudgetDiagnosticsStore = {
      listObjects: () =>
        Promise.resolve({
          items: [
            {
              key: "30110/diagnostics-verify.json",
              lastModifiedMs: now.getTime(),
            },
          ],
        }),
      getObjectStream: () =>
        Promise.resolve(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(diagJson));
              controller.close();
            },
          }),
        ),
    };

    const heartbeats: string[] = [];
    const collected = await collectCiBudgetAuditData({
      now,
      woodpecker: {
        baseUrl: "https://woodpecker.sjer.red",
        token: "test-token",
        repoId: 1,
      },
      diagnosticsStore: fakeStore,
      fetchImpl: createFakeWoodpeckerFetch(runSec),
      readMergedPrNumbers: () => Promise.resolve(new Set([6700])),
      signal: new AbortController().signal,
      heartbeat: (detail) => {
        heartbeats.push(detail);
      },
    });

    expect(collected.degradedSources).toEqual([]);
    expect(collected.input.verifyRuns).toHaveLength(1);
    expect(collected.input.laneRuns).toHaveLength(1);
    expect(collected.input.stepLogs).toHaveLength(1);
    expect(collected.input.mergeTrain).toMatchObject({
      mergedPrCount: 1,
      trainRuns: [expect.objectContaining({ trainId: "MT-100", merged: true })],
    });
    expect(heartbeats.length).toBeGreaterThanOrEqual(3);

    const fakeTracker = createFakeTracker();
    const activities = createCiBudgetAuditActivities({
      now: () => now,
      collect: () => Promise.resolve(collected),
      createTracker: () => fakeTracker.tracker,
      resolveActor: () => ({
        key: "runner:temporal:test-run-1",
        kind: "runner",
        name: "Temporal weekly CI budget audit",
        metadata: { harness: "temporal", sessionId: "test-run-1" },
      }),
      getSignal: () => new AbortController().signal,
      heartbeat: () => {
        // No-op heartbeat in unit test.
      },
    });
    const result = await activities.runCiBudgetAudit();
    expect(result.breachCount).toBe(0);
    expect(result.actions).toEqual([]);
    expect(fakeTracker.callCount()).toBe(0);
  });
});
