import type { ResearchWorkerState } from "@shepherdjerred/iris-protocol/interactive";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, test } from "vitest";
import {
  PlanStateStrip,
  ResearchTrayChip,
} from "#src/features/chat/interactive/plan-state-strip.tsx";
import {
  formatResearchModePillLabel,
  RESEARCH_MODE_EVENT,
  RESEARCH_MODE_OPTIONS,
  ResearchModeControl,
  resolveResearchModeEvent,
} from "#src/features/chat/interactive/research-mode-control.tsx";
import {
  BUILTIN_SLASH_COMMANDS,
  filterSlashCommands,
  parseSlashQuery,
  runSlashCommandAction,
} from "#src/features/chat/slash-command-menu.tsx";
import {
  formatCompactTokens,
  formatWorkerElapsed,
  normalizeScratchOutFile,
  ResearchProgressContent,
  ResearchProgressView,
  summarizeResearchWorkers,
} from "#src/features/workbench/research-progress-view.tsx";
import {
  clearSessionStoreCache,
  getOrCreateSessionStreamStore,
} from "#src/sync/stream-store.ts";

function makeWorker(
  overrides: Partial<ResearchWorkerState> = {},
): ResearchWorkerState {
  return {
    id: "w-1",
    label: "Benchmark pricing tiers",
    modelId: "anthropic/claude-sonnet-4-6",
    status: "running",
    outFile: "research/workers/pricing.md",
    steps: 4,
    sourcesCount: 6,
    inputTokens: 12_400,
    outputTokens: 1800,
    startedAt: "2026-12-29T05:00:00.000Z",
    ...overrides,
  };
}

afterEach(() => {
  clearSessionStoreCache();
});

describe("ResearchProgressView & helpers", () => {
  test("renders empty state explaining how to launch Research Mode", () => {
    const html = renderToStaticMarkup(
      createElement(ResearchProgressContent, {
        workers: [],
        nowMs: Date.parse("2026-12-29T05:02:00.000Z"),
        onOpenScratchFile: () => {
          /* no-op */
        },
      }),
    );

    expect(html).toContain("No research workers yet");
    expect(html).toContain("Research");
    expect(html).toContain("/research");
    expect(html).toContain("Browse scratch/");
  });

  test("renders calm summary strip, worker states, Searching fallback, and secondary report CTA while running", () => {
    const workers: readonly ResearchWorkerState[] = [
      makeWorker({
        id: "w-fresh",
        label: "Initial query sweep",
        status: "running",
        steps: 0,
        sourcesCount: 0,
        inputTokens: 0,
        outputTokens: 0,
        outFile: undefined,
        startedAt: "2026-12-29T05:00:35.000Z",
      }),
      makeWorker({
        id: "w-run",
        label: "Primary literature sweep",
        status: "running",
        steps: 3,
        sourcesCount: 5,
        inputTokens: 8000,
        outputTokens: 1200,
        outFile: "research/workers/literature.md",
        startedAt: "2026-12-29T05:00:00.000Z",
      }),
      makeWorker({
        id: "w-done",
        label: "Competitor matrix",
        modelId: "openai/gpt-5.4-mini",
        status: "done",
        steps: 6,
        sourcesCount: 9,
        inputTokens: 14_000,
        outputTokens: 3500,
        outFile: "research/workers/competitors.md",
        startedAt: "2026-12-29T05:00:00.000Z",
        finishedAt: "2026-12-29T05:01:15.000Z",
      }),
      makeWorker({
        id: "w-err",
        label: "SEC filing parser",
        status: "error",
        steps: 1,
        sourcesCount: 0,
        inputTokens: 900,
        outputTokens: 100,
        outFile: undefined,
        startedAt: "2026-12-29T05:00:10.000Z",
        finishedAt: "2026-12-29T05:00:22.000Z",
        error: "Upstream rate limit exceeded",
      }),
    ];

    const summary = summarizeResearchWorkers(workers);
    expect(summary).toEqual({
      total: 4,
      running: 2,
      done: 1,
      errored: 1,
      totalSources: 14,
      totalTokens: 27_700,
    });
    expect(formatCompactTokens(summary.totalTokens)).toBe("28k");
    expect(
      formatWorkerElapsed(
        "2026-12-29T05:00:00.000Z",
        "2026-12-29T05:01:15.000Z",
        Date.parse("2026-12-29T05:05:00.000Z"),
      ),
    ).toBe("1m 15s");
    expect(normalizeScratchOutFile("./research/workers/pricing.md")).toBe(
      "research/workers/pricing.md",
    );
    expect(
      normalizeScratchOutFile("/tmp/session/scratch/research/report.md"),
    ).toBe("research/report.md");

    const html = renderToStaticMarkup(
      createElement(ResearchProgressContent, {
        workers,
        nowMs: Date.parse("2026-12-29T05:00:45.000Z"),
        onOpenScratchFile: () => {
          /* no-op */
        },
      }),
    );

    expect(html).toContain("iris-research-summary");
    expect(html).not.toContain("iris-research-stats");
    expect(html).toContain("1/4 done");
    expect(html).toContain("1 failed");
    expect(html).toContain("14 sources");
    expect(html).toContain("28k tok");
    expect(html).toContain("Searching…");
    expect(html).not.toContain("0 steps");
    expect(html).not.toContain("iris-btn-primary");
    expect(html).toContain("Open report.md");
    expect(html).toContain("Browse scratch/");
    expect(html).toContain("Primary literature sweep");
    expect(html).toContain("Competitor matrix");
    expect(html).toContain("SEC filing parser");
    expect(html).toContain("claude-sonnet-4-6");
    expect(html).toContain("gpt-5.4-mini");
    expect(html).toContain("Running");
    expect(html).toContain("Done");
    expect(html).toContain("Failed");
    expect(html).toContain("10s");
    expect(html).toContain("45s");
    expect(html).toContain("1m 15s");
    expect(html).toContain("12s");
    expect(html).toContain("Upstream rate limit exceeded");
    expect(html).toContain('role="alert"');
    expect(html).toContain("iris-research-file-link");
    expect(html).toContain("research/workers/literature.md");
    expect(html).toContain("research/workers/competitors.md");
  });

  test("promotes Open report.md to primary style once all workers finish", () => {
    const html = renderToStaticMarkup(
      createElement(ResearchProgressContent, {
        workers: [
          makeWorker({
            id: "w-done",
            status: "done",
            sourcesCount: 12,
            finishedAt: "2026-12-29T05:01:00.000Z",
          }),
        ],
        nowMs: Date.parse("2026-12-29T05:01:05.000Z"),
        onOpenScratchFile: () => {
          /* no-op */
        },
      }),
    );

    expect(html).toContain('class="iris-btn iris-btn-sm iris-btn-primary"');
    expect(html).toContain("1/1 done");
  });

  test("subscribes to SessionStreamStore researchWorkers live state", () => {
    const store = getOrCreateSessionStreamStore("topic-research-1");
    store.pushStreamEvent({
      seq: 1,
      eventId: "e-1",
      sessionId: "topic-research-1",
      timestamp: "2026-12-29T05:00:00.000Z",
      type: "research_worker_updated",
      worker: makeWorker({
        id: "w-live",
        label: "Live pricing audit",
        status: "done",
        sourcesCount: 7,
        finishedAt: "2026-12-29T05:00:30.000Z",
      }),
    });

    const html = renderToStaticMarkup(
      createElement(ResearchProgressView, { sessionId: "topic-research-1" }),
    );
    expect(html).toContain("Live pricing audit");
    expect(html).toContain("1/1 done");
    expect(html).toContain("7 sources");
  });

  test("renders inline ResearchTrayChip and unified tray when workers exist", () => {
    const emptyHtml = renderToStaticMarkup(
      createElement(ResearchTrayChip, {
        workers: [],
        onToggle: () => {
          /* no-op */
        },
      }),
    );
    expect(emptyHtml).toBe("");

    const runningHtml = renderToStaticMarkup(
      createElement(PlanStateStrip, {
        plan: null,
        researchWorkers: [
          makeWorker({ id: "w-1", status: "running", sourcesCount: 4 }),
          makeWorker({ id: "w-2", status: "done", sourcesCount: 5 }),
        ],
        isWorkbenchOpen: true,
        onToggleWorkbench: () => {
          /* no-op */
        },
      }),
    );
    expect(runningHtml).toContain("Research in progress");
    expect(runningHtml).toContain("1/2 workers · 9 sources");
    expect(runningHtml).toContain('aria-pressed="true"');
    expect(runningHtml).toContain('data-running="true"');
    expect(runningHtml).not.toContain("Open Workbench");
  });
});

describe("ResearchModeControl & /research slash command", () => {
  test("formats Research pill labels and renders active accent class with descriptions", () => {
    expect(formatResearchModePillLabel("off")).toBe("Research");
    expect(formatResearchModePillLabel("quick")).toBe("Research · Quick");
    expect(formatResearchModePillLabel("standard")).toBe("Research · Standard");
    expect(formatResearchModePillLabel("deep")).toBe("Research · Deep");
    expect(RESEARCH_MODE_OPTIONS.map((o) => o.value)).toEqual([
      "off",
      "quick",
      "standard",
      "deep",
    ]);

    const offHtml = renderToStaticMarkup(
      createElement(ResearchModeControl, {
        researchMode: "off",
        onSelectResearchMode: () => {
          /* no-op */
        },
      }),
    );
    expect(offHtml).toContain("Research");
    expect(offHtml).not.toContain("iris-research-pill is-active");
    expect(offHtml).toContain("Normal assistant mode");
    expect(offHtml).toContain("5–8 workers, exhaustive multi-pass report");

    const stdHtml = renderToStaticMarkup(
      createElement(ResearchModeControl, {
        researchMode: "standard",
        onSelectResearchMode: () => {
          /* no-op */
        },
      }),
    );
    expect(stdHtml).toContain("Research · Standard");
    expect(stdHtml).toContain("iris-research-pill is-active");
  });

  test("cycles research mode cleanly on /research custom event", () => {
    expect(resolveResearchModeEvent("off", "standard")).toBe("standard");
    expect(resolveResearchModeEvent("standard", "standard")).toBe("deep");
    expect(resolveResearchModeEvent("deep", "standard")).toBe("off");
    expect(resolveResearchModeEvent("quick", "standard")).toBe("standard");
    expect(resolveResearchModeEvent("deep", "off")).toBe("off");
  });

  test("matches /research slash command and dispatches iris:set-research-mode", () => {
    const query = parseSlashQuery("/res");
    expect(query).toBe("res");
    const matches = filterSlashCommands(query ?? "");
    expect(matches.some((item) => item.command === "/research")).toBe(true);

    const researchItem = BUILTIN_SLASH_COMMANDS.find(
      (item) => item.command === "/research",
    );
    expect(researchItem).toBeDefined();
    if (researchItem === undefined) return;
    expect(researchItem.title).toBe("Research mode");

    let dispatchedMode: unknown = null;
    let draftValue = "/research";
    let focused = false;
    const listener = (event: Event) => {
      if (event instanceof CustomEvent) {
        const detail: unknown = event.detail;
        if (typeof detail === "object" && detail !== null) {
          dispatchedMode = Reflect.get(detail, "mode");
        }
      }
    };
    globalThis.addEventListener(RESEARCH_MODE_EVENT, listener);
    try {
      runSlashCommandAction(researchItem, {
        isStreaming: false,
        onUpdateDraft: (next) => {
          draftValue = next;
        },
        onFocusInput: () => {
          focused = true;
        },
        onSubmitPrompt: () => {
          /* no-op */
        },
        onQueuePrompt: () => {
          /* no-op */
        },
      });
    } finally {
      globalThis.removeEventListener(RESEARCH_MODE_EVENT, listener);
    }

    expect(dispatchedMode).toBe("standard");
    expect(draftValue).toBe("");
    expect(focused).toBe(true);
  });
});
