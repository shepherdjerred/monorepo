import type {
  IngestEvalPayload,
  IngestRunPayload,
} from "@shepherdjerred/test-engine/shared/ingest-schema.ts";

export const DAY_MS = 86_400_000;
const SHA = "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2";

export function makeCase(
  overrides: Partial<IngestRunPayload["testCases"][number]> & {
    readonly caseName: string;
  },
): IngestRunPayload["testCases"][number] {
  return {
    workspace: "@shepherdjerred/golink",
    suiteName: "src/db.test.ts",
    runner: "vitest",
    status: "passed",
    durationMs: 250,
    retries: 0,
    ...overrides,
  };
}

export function makeCov(
  workspace: string,
  linesCovered: number,
  linesTotal: number,
  s3Key: string,
): NonNullable<IngestRunPayload["coverage"]>[number] {
  return {
    workspace,
    format: "lcov",
    linesTotal,
    linesCovered,
    functionsTotal: 20,
    functionsCovered: 15,
    branchesTotal: 20,
    branchesCovered: 15,
    s3Key,
  };
}

export function makeRun(
  overrides: Partial<IngestRunPayload> & {
    readonly pipelineNumber: number;
    readonly startedAt: string;
  },
): IngestRunPayload {
  return {
    workflow: "verify",
    commitSha: SHA,
    branch: "main",
    event: "push",
    prNumber: null,
    status: "passed",
    durationMs: 100_000,
    s3Prefix: `s3://test-engine/runs/${String(overrides.pipelineNumber)}/verify`,
    testCases: [],
    coverage: [],
    ...overrides,
  };
}

export function makeEval(
  overrides: Partial<IngestEvalPayload> & {
    readonly suite: string;
    readonly startedAt: string;
  },
): IngestEvalPayload {
  return {
    workspace: "@shepherdjerred/golink",
    cadence: "scheduled",
    target: "deterministic",
    commitSha: SHA,
    branch: "main",
    status: "passed",
    primaryMetricName: "macro_f1",
    primaryMetricValue: 0.92,
    primaryMetricUnit: "F1",
    primaryThreshold: 0.85,
    durationMs: 12_000,
    s3Prefix: `evals/${overrides.suite}/1`,
    metrics: [
      {
        name: "macro_f1",
        value: 0.92,
        unit: "F1",
        threshold: 0.85,
        comparator: "gte",
        passed: true,
      },
    ],
    cases: [
      {
        caseName: "baseline-case",
        status: "passed",
        score: 0.92,
        durationMs: 6000,
      },
    ],
    ...overrides,
  };
}
