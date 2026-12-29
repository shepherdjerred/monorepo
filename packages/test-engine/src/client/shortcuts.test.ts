import {
  createShortcutRegistry,
  type ShortcutEvent,
} from "@shepherdjerred/console-ui";
import { describe, expect, test, vi } from "vitest";
import { testEngineShell } from "./shortcuts.ts";

const { buildPaletteSections, registerShortcuts } = testEngineShell;

function keyEvent(key: string): ShortcutEvent {
  return {
    key,
    code: "",
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: key === "?",
    target: null,
    defaultPrevented: false,
    preventDefault: vi.fn(),
  };
}

describe("registerTestEngineShortcuts", () => {
  test("navigates on g-chords, opens help on ?, focuses search on /, and lists Mod+K", () => {
    const registry = createShortcutRegistry({
      target: null,
      groups: ["Navigation", "General"],
      isBlocked: () => false,
      ownsKeys: () => false,
    });
    const navigate = vi.fn();
    const openShortcuts = vi.fn();
    const focusSearch = vi.fn(() => true);

    const unregister = registerShortcuts(registry, {
      navigate,
      openShortcuts,
      focusSearch,
    });

    registry.handleKeyDown(keyEvent("g"));
    registry.handleKeyDown(keyEvent("f"));
    expect(navigate).toHaveBeenCalledWith("/flakes");

    registry.handleKeyDown(keyEvent("g"));
    registry.handleKeyDown(keyEvent("r"));
    expect(navigate).toHaveBeenCalledWith("/runs");

    registry.handleKeyDown(keyEvent("?"));
    expect(openShortcuts).toHaveBeenCalledTimes(1);

    registry.handleKeyDown(keyEvent("/"));
    expect(focusSearch).toHaveBeenCalledTimes(1);

    const sheetIds = registry
      .sheet()
      .flatMap((group) => group.shortcuts.map((item) => item.id));
    expect(sheetIds).toContain("command-palette");
    expect(sheetIds).toContain("help");
    expect(sheetIds).toContain("nav-overview");

    unregister();
    expect(registry.active()).toHaveLength(0);
  });
});

describe("buildTestEnginePaletteSections", () => {
  test("includes navigation plus loaded workspaces, runs, flakes, and evals", () => {
    const navigate = vi.fn();
    const sections = buildPaletteSections({
      workspaces: ["@shepherdjerred/tracker"],
      runs: [
        {
          id: "run-1",
          pipelineNumber: 412,
          workflow: "ci",
          testClass: "unit",
          trigger: "main",
          coverageScope: null,
          commitSha: "abcdef1234567890",
          branch: "main",
          event: "push",
          prNumber: null,
          status: "failed",
          durationMs: 12_000,
          startedAt: "2026-12-06T19:00:00.000Z",
          ingestedAt: "2026-12-06T19:01:00.000Z",
          s3Prefix: null,
          totalCases: 10,
          passedCases: 9,
          failedCases: 1,
          flakyCases: 0,
          skippedCases: 0,
          lineCoveragePct: null,
        },
      ],
      flakes: [
        {
          testCaseId: "tc-1",
          workspace: "@shepherdjerred/golink",
          suiteName: "redirect.test.ts",
          caseName: "resolves alias",
          filePath: "packages/golink/redirect.test.ts",
          runner: "vitest",
          totalExecutions: 10,
          flakyExecutions: 2,
          failedExecutions: 0,
          flakeRate: 20,
          avgDurationMs: 500,
          lastSeenAt: "2026-12-06T19:00:00.000Z",
          latestFailureKind: null,
          latestFailureMessage: null,
        },
      ],
      evals: [
        {
          suite: "scout-lane-priors",
          workspace: "@shepherdjerred/scout-for-lol",
          cadence: "scheduled",
          target: "v1",
          latestRunId: "eval-1",
          latestStatus: "passed",
          primaryMetricName: "accuracy",
          primaryMetricValue: 0.92,
          primaryMetricUnit: "ratio",
          primaryThreshold: 0.85,
          latestStartedAt: "2026-12-06T19:00:00.000Z",
          runCount: 4,
          stale: false,
          trend: [],
        },
      ],
      onNavigate: navigate,
    });

    expect(sections.map((section) => section.heading)).toEqual([
      "Test Engine",
      "Workspaces",
      "Recent runs",
      "Flaky tests",
      "Eval suites",
    ]);

    const runItem = sections[2]?.items[0];
    expect(runItem?.label).toBe("#412 ci");
    runItem?.run?.(undefined);
    expect(navigate).toHaveBeenCalledWith("/runs/run-1");
  });
});
