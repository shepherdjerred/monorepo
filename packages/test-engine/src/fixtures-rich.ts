import { buildSampleRuns } from "./fixtures.ts";
import { InMemoryTestEngineRepository } from "./store/repository-memory.ts";
import type {
  IngestEvalPayload,
  IngestRunPayload,
} from "./shared/ingest-schema.ts";

export function buildSampleEvalRuns(
  now: Date = new Date(),
): readonly IngestEvalPayload[] {
  const dayMs = 86_400_000;
  return [
    {
      suite: "scout-lane-priors",
      workspace: "@scout-for-lol/backend",
      cadence: "scheduled",
      target: "deterministic",
      commitSha: "c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4",
      branch: "main",
      status: "passed",
      primaryMetricName: "macro_f1",
      primaryMetricValue: 0.912,
      primaryMetricUnit: "F1",
      primaryThreshold: 0.88,
      durationMs: 14_200,
      startedAt: new Date(now.getTime() - 1 * dayMs).toISOString(),
      s3Prefix: "evals/scout-lane-priors/2026-12-13",
      metrics: [
        {
          name: "macro_f1",
          value: 0.912,
          unit: "F1",
          threshold: 0.88,
          comparator: "gte",
          passed: true,
        },
        {
          name: "top_accuracy",
          value: 0.934,
          unit: "ratio",
          threshold: 0.9,
          comparator: "gte",
          passed: true,
        },
      ],
      cases: [
        {
          caseName: "ranked-solo-gold-plus",
          status: "passed",
          score: 0.92,
          durationMs: 7100,
        },
        {
          caseName: "aram-flex-fallback",
          status: "passed",
          score: 0.904,
          durationMs: 7100,
        },
      ],
    },
    {
      suite: "streambot-voice-corpus",
      workspace: "@shepherdjerred/streambot",
      cadence: "manual",
      target: "hey-streambot",
      commitSha: "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2",
      branch: "main",
      status: "passed",
      primaryMetricName: "wake_tpr",
      primaryMetricValue: 99.1,
      primaryMetricUnit: "%",
      primaryThreshold: 98,
      durationMs: 28_400,
      startedAt: new Date(now.getTime() - 9 * dayMs).toISOString(),
      s3Prefix: "evals/streambot-voice-corpus/2026-12-05",
      metrics: [
        {
          name: "wake_tpr",
          value: 99.1,
          unit: "%",
          threshold: 98,
          comparator: "gte",
          passed: true,
        },
        {
          name: "false_accepts_per_hour",
          value: 0,
          unit: "FA/h",
          threshold: 0.5,
          comparator: "lte",
          passed: true,
        },
      ],
      cases: [
        {
          caseName: "positive-wake-phrases",
          status: "passed",
          score: 0.991,
          durationMs: 16_000,
        },
        {
          caseName: "negative-background-speech",
          status: "passed",
          score: 1,
          durationMs: 12_400,
        },
      ],
    },
  ];
}

export function buildMultiClassSampleRuns(
  now: Date = new Date(),
): readonly IngestRunPayload[] {
  const hourMs = 3_600_000;
  return [
    ...buildSampleRuns(now),
    {
      pipelineNumber: 413,
      workflow: "playwright-e2e",
      commitSha: "d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5",
      branch: "main",
      event: "push",
      prNumber: null,
      status: "passed",
      durationMs: 95_000,
      startedAt: new Date(now.getTime() - 5 * hourMs).toISOString(),
      testCases: [
        {
          workspace: "@shepherdjerred/alert-dashboard",
          suiteName: "e2e/hub-views.spec.ts",
          caseName: "renders hub dashboard",
          runner: "playwright",
          status: "passed",
          durationMs: 3200,
          retries: 0,
        },
        {
          workspace: "@shepherdjerred/alert-dashboard",
          suiteName: "src/client/app.browser.test.tsx",
          caseName: "passes axe-core checks",
          runner: "vitest-browser",
          status: "passed",
          durationMs: 640,
          retries: 0,
        },
      ],
    },
    {
      pipelineNumber: 414,
      workflow: "verify-browser-coverage-nightly",
      commitSha: "d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5",
      branch: "main",
      event: "manual",
      prNumber: null,
      status: "passed",
      durationMs: 112_000,
      startedAt: new Date(now.getTime() - 4 * hourMs).toISOString(),
      testCases: [
        {
          workspace: "@shepherdjerred/alert-dashboard",
          suiteName: "src/client/app.browser.test.tsx",
          caseName: "passes axe-core checks",
          runner: "vitest-browser",
          status: "passed",
          durationMs: 710,
          retries: 0,
        },
      ],
      coverage: [
        {
          workspace: "@shepherdjerred/alert-dashboard",
          format: "lcov",
          linesTotal: 500,
          linesCovered: 382,
          functionsTotal: 100,
          functionsCovered: 76,
          branchesTotal: 120,
          branchesCovered: 84,
        },
      ],
    },
    {
      pipelineNumber: 415,
      workflow: "verify-extended",
      commitSha: "d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5",
      branch: "main",
      event: "manual",
      prNumber: null,
      status: "passed",
      durationMs: 420_000,
      startedAt: new Date(now.getTime() - 3 * hourMs).toISOString(),
      testCases: [
        {
          workspace: "@shepherdjerred/tracker",
          suiteName: "src/postgres.integration.test.ts",
          caseName: "runs migrations cleanly",
          runner: "vitest",
          status: "passed",
          durationMs: 5400,
          retries: 0,
        },
      ],
      coverage: [
        {
          workspace: "@shepherdjerred/tracker",
          format: "lcov",
          linesTotal: 1000,
          linesCovered: 680,
          functionsTotal: 200,
          functionsCovered: 136,
          branchesTotal: 400,
          branchesCovered: 240,
        },
      ],
    },
    {
      pipelineNumber: 416,
      workflow: "alert-dashboard-sqlite",
      commitSha: "d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5",
      branch: "main",
      event: "push",
      prNumber: null,
      status: "passed",
      durationMs: 11_000,
      startedAt: new Date(now.getTime() - 2 * hourMs).toISOString(),
      testCases: [
        {
          workspace: "@shepherdjerred/alert-dashboard",
          suiteName: "integration/sqlite.integration.test.ts",
          caseName: "applies migrations",
          runner: "vitest",
          status: "passed",
          durationMs: 420,
          retries: 0,
        },
      ],
    },
  ];
}

export async function createRichSeededRepository(
  now: Date = new Date(),
): Promise<{
  readonly repository: InMemoryTestEngineRepository;
  readonly runIds: readonly string[];
  readonly evalRunIds: readonly string[];
}> {
  const repository = new InMemoryTestEngineRepository(() => now);
  const runIds: string[] = [];
  for (const payload of buildMultiClassSampleRuns(now)) {
    const result = await repository.ingestRun(payload);
    runIds.push(result.runId);
  }
  const evalRunIds: string[] = [];
  for (const evalPayload of buildSampleEvalRuns(now)) {
    const result = await repository.ingestEval(evalPayload);
    evalRunIds.push(result.evalRunId);
  }
  return { repository, runIds, evalRunIds };
}
