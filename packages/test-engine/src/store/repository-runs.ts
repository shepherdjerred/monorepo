import { isFlakyExecution, percent } from "./repository.ts";
import {
  parseCoverageScope,
  parseTestClass,
  parseTriggerKind,
} from "@shepherdjerred/test-engine/shared/classification.ts";
import type { RunSummaryRow } from "@shepherdjerred/test-engine/shared/ingest-schema.ts";

export type RunExecutionCounts = {
  readonly totalCases: number;
  readonly passedCases: number;
  readonly failedCases: number;
  readonly flakyCases: number;
  readonly skippedCases: number;
};

type RunSummaryBase = {
  readonly id: string;
  readonly pipelineNumber: number;
  readonly workflow: string;
  readonly testClass: string;
  readonly trigger: string;
  readonly commitSha: string;
  readonly branch: string;
  readonly event: string;
  readonly prNumber: number | null;
  readonly status: string;
  readonly durationMs: number;
  readonly startedAt: Date;
  readonly ingestedAt: Date;
  readonly s3Prefix: string | null;
  readonly coverageRun: {
    readonly scope: string;
    readonly totalLines: number;
    readonly coveredLines: number;
  } | null;
};

export function summarizeRunRowFromCounts(
  input: RunSummaryBase & { readonly counts: RunExecutionCounts },
): RunSummaryRow {
  return {
    id: input.id,
    pipelineNumber: input.pipelineNumber,
    workflow: input.workflow,
    testClass: parseTestClass(input.testClass),
    trigger: parseTriggerKind(input.trigger),
    coverageScope:
      input.coverageRun === null
        ? null
        : parseCoverageScope(input.coverageRun.scope),
    commitSha: input.commitSha,
    branch: input.branch,
    event: input.event,
    prNumber: input.prNumber,
    status: input.status,
    durationMs: input.durationMs,
    startedAt: input.startedAt.toISOString(),
    ingestedAt: input.ingestedAt.toISOString(),
    s3Prefix: input.s3Prefix,
    totalCases: input.counts.totalCases,
    passedCases: input.counts.passedCases,
    failedCases: input.counts.failedCases,
    flakyCases: input.counts.flakyCases,
    skippedCases: input.counts.skippedCases,
    lineCoveragePct:
      input.coverageRun === null
        ? null
        : percent(input.coverageRun.coveredLines, input.coverageRun.totalLines),
  };
}

export function summarizeRunRow(
  input: RunSummaryBase & {
    readonly executions: readonly {
      readonly status: string;
    }[];
  },
): RunSummaryRow {
  let passedCases = 0;
  let failedCases = 0;
  let flakyCases = 0;
  let skippedCases = 0;
  for (const exec of input.executions) {
    if (isFlakyExecution(exec.status)) {
      flakyCases += 1;
      continue;
    }
    switch (exec.status) {
      case "passed":
        passedCases += 1;
        break;
      case "failed":
        failedCases += 1;
        break;
      case "skipped":
        skippedCases += 1;
        break;
      default:
        break;
    }
  }
  return summarizeRunRowFromCounts({
    ...input,
    counts: {
      totalCases: input.executions.length,
      passedCases,
      failedCases,
      flakyCases,
      skippedCases,
    },
  });
}
