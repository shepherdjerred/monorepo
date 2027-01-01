import { sumCoverageTotals } from "./repository-coverage.ts";
import {
  normalizeEvalCaseFields,
  normalizeEvalMetricFields,
  normalizeEvalRunFields,
  type RawEvalRunFull,
} from "./repository-evals.ts";
import {
  deriveCoverageScope,
  deriveTestClass,
  deriveTrigger,
} from "@shepherdjerred/test-engine/shared/classification.ts";
import { isFlakyExecution } from "./repository.ts";
import type { OverviewExecutionStats } from "@shepherdjerred/test-engine/shared/execution-stats.ts";
import type {
  CoverageScope,
  IngestEvalPayload,
  IngestEvalResult,
  IngestRunPayload,
  IngestRunResult,
  IngestTestCase,
} from "@shepherdjerred/test-engine/shared/ingest-schema.ts";

export type StoredRun = {
  id: string;
  pipelineNumber: number;
  workflow: string;
  testClass: string;
  trigger: string;
  commitSha: string;
  branch: string;
  event: string;
  prNumber: number | null;
  status: string;
  durationMs: number;
  startedAt: Date;
  s3Prefix: string | null;
  ingestedAt: Date;
};

export type StoredCase = {
  id: string;
  workspace: string;
  suiteName: string;
  caseName: string;
  filePath: string | null;
  runner: string;
  firstSeenAt: Date;
  lastSeenAt: Date;
};

export type StoredExecution = {
  id: string;
  runId: string;
  testCaseId: string;
  status: string;
  durationMs: number;
  retries: number;
  failureKind: string | null;
  failureMessage: string | null;
  createdAt: Date;
};

export type StoredWorkspaceCoverage = {
  id: string;
  workspace: string;
  format: string;
  linesTotal: number;
  linesCovered: number;
  functionsTotal: number;
  functionsCovered: number;
  branchesTotal: number;
  branchesCovered: number;
  s3Key: string | null;
};

export type StoredCoverageRun = {
  id: string;
  runId: string;
  scope: CoverageScope;
  totalLines: number;
  coveredLines: number;
  totalFunctions: number;
  coveredFunctions: number;
  totalBranches: number;
  coveredBranches: number;
  createdAt: Date;
  workspaces: StoredWorkspaceCoverage[];
};

export type CoverageOfRun = {
  readonly cov: StoredCoverageRun;
  readonly run: StoredRun;
};

export type MemoryStore = {
  readonly runs: Map<string, StoredRun>;
  readonly runIdByPipelineWorkflow: Map<string, string>;
  readonly cases: Map<string, StoredCase>;
  readonly caseIdByKey: Map<string, string>;
  executions: StoredExecution[];
  readonly coverageByRunId: Map<string, StoredCoverageRun>;
  readonly evalRuns: Map<string, RawEvalRunFull>;
};

export function createMemoryStore(): MemoryStore {
  return {
    runs: new Map(),
    runIdByPipelineWorkflow: new Map(),
    cases: new Map(),
    caseIdByKey: new Map(),
    executions: [],
    coverageByRunId: new Map(),
    evalRuns: new Map(),
  };
}

function upsertCaseInStore(
  store: MemoryStore,
  tc: IngestTestCase,
  startedAt: Date,
): string {
  const key = `${tc.workspace}\0${tc.suiteName}\0${tc.caseName}`;
  const existingId = store.caseIdByKey.get(key);
  if (existingId === undefined) {
    const caseId = crypto.randomUUID();
    store.caseIdByKey.set(key, caseId);
    store.cases.set(caseId, {
      id: caseId,
      workspace: tc.workspace,
      suiteName: tc.suiteName,
      caseName: tc.caseName,
      filePath: tc.filePath ?? null,
      runner: tc.runner,
      firstSeenAt: startedAt,
      lastSeenAt: startedAt,
    });
    return caseId;
  }

  const existing = store.cases.get(existingId);
  if (existing !== undefined) {
    existing.filePath = tc.filePath ?? null;
    existing.runner = tc.runner;
    if (startedAt.getTime() >= existing.lastSeenAt.getTime()) {
      existing.lastSeenAt = startedAt;
    }
    if (startedAt.getTime() < existing.firstSeenAt.getTime()) {
      existing.firstSeenAt = startedAt;
    }
  }
  return existingId;
}

export function ingestRunIntoStore(
  store: MemoryStore,
  payload: IngestRunPayload,
  now: Date,
): IngestRunResult {
  const startedAt = new Date(payload.startedAt);
  const runKey = `${String(payload.pipelineNumber)}\0${payload.workflow}`;
  const existingId = store.runIdByPipelineWorkflow.get(runKey);
  const created = existingId === undefined;
  const runId = existingId ?? crypto.randomUUID();
  const testClass = payload.testClass ?? deriveTestClass(payload.workflow);
  const trigger =
    payload.trigger ??
    deriveTrigger(payload.workflow, payload.event, payload.branch);
  const coverageScope =
    payload.coverageScope ?? deriveCoverageScope(payload.workflow);

  store.runs.set(runId, {
    id: runId,
    pipelineNumber: payload.pipelineNumber,
    workflow: payload.workflow,
    testClass,
    trigger,
    commitSha: payload.commitSha,
    branch: payload.branch,
    event: payload.event,
    prNumber: payload.prNumber ?? null,
    status: payload.status,
    durationMs: payload.durationMs,
    startedAt,
    s3Prefix: payload.s3Prefix ?? null,
    ingestedAt: now,
  });
  store.runIdByPipelineWorkflow.set(runKey, runId);

  store.executions = store.executions.filter((exec) => exec.runId !== runId);

  for (const tc of payload.testCases) {
    const caseId = upsertCaseInStore(store, tc, startedAt);
    store.executions.push({
      id: crypto.randomUUID(),
      runId,
      testCaseId: caseId,
      status: tc.status,
      durationMs: tc.durationMs,
      retries: tc.retries,
      failureKind: tc.failureKind ?? null,
      failureMessage: tc.failureMessage ?? null,
      createdAt: startedAt,
    });
  }

  let coverageWorkspacesIngested = 0;
  if (payload.coverage !== undefined) {
    store.coverageByRunId.delete(runId);
    if (payload.coverage.length > 0) {
      const totals = sumCoverageTotals(payload.coverage);
      store.coverageByRunId.set(runId, {
        id: crypto.randomUUID(),
        runId,
        scope: coverageScope,
        ...totals,
        createdAt: startedAt,
        workspaces: payload.coverage.map((item) => ({
          id: crypto.randomUUID(),
          workspace: item.workspace,
          format: item.format,
          linesTotal: item.linesTotal,
          linesCovered: item.linesCovered,
          functionsTotal: item.functionsTotal,
          functionsCovered: item.functionsCovered,
          branchesTotal: item.branchesTotal,
          branchesCovered: item.branchesCovered,
          s3Key: item.s3Key ?? null,
        })),
      });
      coverageWorkspacesIngested = payload.coverage.length;
    }
  }

  return {
    runId,
    created,
    testCasesIngested: payload.testCases.length,
    coverageWorkspacesIngested,
  };
}

export function ingestEvalIntoStore(
  store: MemoryStore,
  payload: IngestEvalPayload,
  now: Date,
): IngestEvalResult {
  const evalRunId = crypto.randomUUID();
  store.evalRuns.set(evalRunId, {
    id: evalRunId,
    ...normalizeEvalRunFields(payload, now),
    metrics: payload.metrics.map((metric) => ({
      id: crypto.randomUUID(),
      ...normalizeEvalMetricFields(metric),
    })),
    cases: payload.cases.map((item) => ({
      id: crypto.randomUUID(),
      ...normalizeEvalCaseFields(item),
    })),
  });

  return {
    evalRunId,
    metricsIngested: payload.metrics.length,
    casesIngested: payload.cases.length,
  };
}

/** Counts the executions since `cutoff`, optionally of one trigger's runs. */
export function summarizeStoredExecutions(
  store: Pick<MemoryStore, "runs" | "executions">,
  cutoff: Date,
  trigger: string | undefined,
): OverviewExecutionStats {
  const executions = store.executions.filter(
    (exec) =>
      exec.createdAt.getTime() >= cutoff.getTime() &&
      (trigger === undefined ||
        store.runs.get(exec.runId)?.trigger === trigger),
  );
  const flakyCaseIds = new Set(
    executions
      .filter((exec) => isFlakyExecution(exec.status))
      .map((exec) => exec.testCaseId),
  );
  return {
    totalExecutions: executions.length,
    flakyTestCount: flakyCaseIds.size,
  };
}
