import { InMemoryTestEngineRepository } from "./store/repository-memory.ts";
import type { IngestRunPayload } from "./shared/ingest-schema.ts";

export function buildSampleRuns(
  now: Date = new Date(),
): readonly IngestRunPayload[] {
  const dayMs = 86_400_000;
  const run1At = new Date(now.getTime() - 2 * dayMs).toISOString();
  const run2At = new Date(now.getTime() - 1 * dayMs).toISOString();
  const run3At = new Date(now.getTime() - 2 * 3_600_000).toISOString();

  return [
    {
      pipelineNumber: 410,
      workflow: "ci",
      commitSha: "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2",
      branch: "main",
      event: "push",
      prNumber: null,
      status: "passed",
      durationMs: 142_000,
      startedAt: run1At,
      s3Prefix: "s3://test-engine/runs/410/ci",
      testCases: [
        {
          workspace: "@shepherdjerred/tracker",
          suiteName: "src/server/issues.test.ts",
          caseName: "creates and transitions an issue",
          filePath: "packages/tracker/src/server/issues.test.ts",
          runner: "vitest",
          status: "passed",
          durationMs: 420,
          retries: 0,
        },
        {
          workspace: "@shepherdjerred/golink",
          suiteName: "src/server/redirect.test.ts",
          caseName: "resolves tailscale alias with query string",
          filePath: "packages/golink/src/server/redirect.test.ts",
          runner: "vitest",
          status: "flaky",
          durationMs: 1850,
          retries: 1,
          failureKind: "TimeoutError",
          failureMessage:
            "Timed out waiting for DNS cache refresh after 1500ms",
        },
        {
          workspace: "@shepherdjerred/delivery",
          suiteName: "src/e2e/rollout.spec.ts",
          caseName: "promotes canary release to production",
          filePath: "packages/delivery/src/e2e/rollout.spec.ts",
          runner: "playwright",
          status: "passed",
          durationMs: 8400,
          retries: 0,
        },
      ],
      coverage: [
        {
          workspace: "@shepherdjerred/tracker",
          format: "lcov",
          linesTotal: 1000,
          linesCovered: 810,
          functionsTotal: 200,
          functionsCovered: 162,
          branchesTotal: 400,
          branchesCovered: 280,
          s3Key: "runs/410/ci/tracker/lcov.info",
        },
        {
          workspace: "@shepherdjerred/golink",
          format: "lcov",
          linesTotal: 500,
          linesCovered: 440,
          functionsTotal: 80,
          functionsCovered: 72,
          branchesTotal: 150,
          branchesCovered: 120,
          s3Key: "runs/410/ci/golink/lcov.info",
        },
      ],
    },
    {
      pipelineNumber: 411,
      workflow: "ci",
      commitSha: "b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3",
      branch: "feat/test-engine",
      event: "pull_request",
      prNumber: 912,
      status: "failed",
      durationMs: 168_000,
      startedAt: run2At,
      s3Prefix: "s3://test-engine/runs/411/ci",
      testCases: [
        {
          workspace: "@shepherdjerred/tracker",
          suiteName: "src/server/issues.test.ts",
          caseName: "creates and transitions an issue",
          filePath: "packages/tracker/src/server/issues.test.ts",
          runner: "vitest",
          status: "passed",
          durationMs: 490,
          retries: 0,
        },
        {
          workspace: "@shepherdjerred/golink",
          suiteName: "src/server/redirect.test.ts",
          caseName: "resolves tailscale alias with query string",
          filePath: "packages/golink/src/server/redirect.test.ts",
          runner: "vitest",
          status: "failed",
          durationMs: 2300,
          retries: 2,
          failureKind: "AssertionError",
          failureMessage: "Expected status 302 but received 503",
        },
        {
          workspace: "@shepherdjerred/delivery",
          suiteName: "src/e2e/rollout.spec.ts",
          caseName: "promotes canary release to production",
          filePath: "packages/delivery/src/e2e/rollout.spec.ts",
          runner: "playwright",
          status: "passed",
          durationMs: 9100,
          retries: 0,
        },
      ],
      coverage: [
        {
          workspace: "@shepherdjerred/tracker",
          format: "lcov",
          linesTotal: 1020,
          linesCovered: 840,
          functionsTotal: 204,
          functionsCovered: 170,
          branchesTotal: 410,
          branchesCovered: 295,
          s3Key: "runs/411/ci/tracker/lcov.info",
        },
        {
          workspace: "@shepherdjerred/golink",
          format: "lcov",
          linesTotal: 510,
          linesCovered: 455,
          functionsTotal: 82,
          functionsCovered: 75,
          branchesTotal: 152,
          branchesCovered: 124,
          s3Key: "runs/411/ci/golink/lcov.info",
        },
      ],
    },
    {
      pipelineNumber: 412,
      workflow: "ci",
      commitSha: "c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4",
      branch: "main",
      event: "push",
      prNumber: null,
      status: "passed",
      durationMs: 136_000,
      startedAt: run3At,
      s3Prefix: "s3://test-engine/runs/412/ci",
      testCases: [
        {
          workspace: "@shepherdjerred/tracker",
          suiteName: "src/server/issues.test.ts",
          caseName: "creates and transitions an issue",
          filePath: "packages/tracker/src/server/issues.test.ts",
          runner: "vitest",
          status: "passed",
          durationMs: 380,
          retries: 0,
        },
        {
          workspace: "@shepherdjerred/golink",
          suiteName: "src/server/redirect.test.ts",
          caseName: "resolves tailscale alias with query string",
          filePath: "packages/golink/src/server/redirect.test.ts",
          runner: "vitest",
          status: "flaky",
          durationMs: 1400,
          retries: 1,
        },
        {
          workspace: "@shepherdjerred/delivery",
          suiteName: "src/e2e/rollout.spec.ts",
          caseName: "promotes canary release to production",
          filePath: "packages/delivery/src/e2e/rollout.spec.ts",
          runner: "playwright",
          status: "passed",
          durationMs: 7900,
          retries: 0,
        },
        {
          workspace: "packages/tasknotes-windows",
          suiteName: "SyncEngineTests",
          caseName: "reconciles offline edits",
          filePath: "packages/tasknotes-windows/Tests/SyncEngineTests.cs",
          runner: "dotnet",
          status: "skipped",
          durationMs: 0,
          retries: 0,
        },
      ],
      coverage: [
        {
          workspace: "@shepherdjerred/tracker",
          format: "lcov",
          linesTotal: 1030,
          linesCovered: 865,
          functionsTotal: 205,
          functionsCovered: 174,
          branchesTotal: 412,
          branchesCovered: 305,
          s3Key: "runs/412/ci/tracker/lcov.info",
        },
        {
          workspace: "@shepherdjerred/golink",
          format: "lcov",
          linesTotal: 510,
          linesCovered: 462,
          functionsTotal: 82,
          functionsCovered: 76,
          branchesTotal: 152,
          branchesCovered: 128,
          s3Key: "runs/412/ci/golink/lcov.info",
        },
        {
          workspace: "packages/tasknotes-windows",
          format: "cobertura",
          linesTotal: 600,
          linesCovered: 468,
          functionsTotal: 90,
          functionsCovered: 72,
          branchesTotal: 180,
          branchesCovered: 117,
          s3Key: "runs/412/ci/tasknotes-windows/coverage.cobertura.xml",
        },
      ],
    },
  ];
}

export async function createSeededRepository(now: Date = new Date()): Promise<{
  readonly repository: InMemoryTestEngineRepository;
  readonly runIds: readonly string[];
}> {
  const repository = new InMemoryTestEngineRepository(() => now);
  const runIds: string[] = [];
  for (const payload of buildSampleRuns(now)) {
    const result = await repository.ingestRun(payload);
    runIds.push(result.runId);
  }
  return { repository, runIds };
}
