import {
  EvalCadenceSchema,
  EvalCaseStatusSchema,
  EvalComparatorSchema,
  EvalStatusSchema,
  type EvalCadence,
  type EvalCaseRow,
  type EvalCaseStatus,
  type EvalComparator,
  type EvalMetricRow,
  type EvalRunDetail,
  type EvalRunSummary,
  type EvalStatus,
  type EvalSuiteSummary,
  type IngestEvalPayload,
  type WindowDays,
} from "@shepherdjerred/test-engine/shared/ingest-schema.ts";

export function normalizeEvalRunFields(payload: IngestEvalPayload, now: Date) {
  return {
    suite: payload.suite,
    workspace: payload.workspace,
    cadence: payload.cadence,
    target: payload.target ?? null,
    commitSha: payload.commitSha,
    branch: payload.branch,
    status: payload.status,
    primaryMetricName: payload.primaryMetricName,
    primaryMetricValue: payload.primaryMetricValue,
    primaryMetricUnit: payload.primaryMetricUnit ?? null,
    primaryThreshold: payload.primaryThreshold ?? null,
    durationMs: payload.durationMs,
    startedAt: new Date(payload.startedAt),
    s3Prefix: payload.s3Prefix ?? null,
    ingestedAt: now,
  };
}

export function normalizeEvalMetricFields(
  metric: IngestEvalPayload["metrics"][number],
) {
  return {
    name: metric.name,
    value: metric.value,
    unit: metric.unit ?? null,
    threshold: metric.threshold ?? null,
    comparator: metric.comparator ?? null,
    passed: metric.passed,
  };
}

export function normalizeEvalCaseFields(
  item: IngestEvalPayload["cases"][number],
) {
  return {
    caseName: item.caseName,
    status: item.status,
    score: item.score ?? null,
    durationMs: item.durationMs,
    detail: item.detail ?? null,
  };
}

const MS_PER_DAY = 86_400_000;
export const EVAL_STALE_DAYS = 7;

export type RawEvalMetric = {
  readonly id: string;
  readonly name: string;
  readonly value: number;
  readonly unit: string | null;
  readonly threshold: number | null;
  readonly comparator: string | null;
  readonly passed: boolean;
};

export type RawEvalCase = {
  readonly id: string;
  readonly caseName: string;
  readonly status: string;
  readonly score: number | null;
  readonly durationMs: number;
  readonly detail: string | null;
};

export type RawEvalRun = {
  readonly id: string;
  readonly suite: string;
  readonly workspace: string;
  readonly cadence: string;
  readonly target: string | null;
  readonly commitSha: string;
  readonly branch: string;
  readonly status: string;
  readonly primaryMetricName: string;
  readonly primaryMetricValue: number;
  readonly primaryMetricUnit: string | null;
  readonly primaryThreshold: number | null;
  readonly durationMs: number;
  readonly startedAt: Date;
  readonly s3Prefix: string | null;
  readonly ingestedAt: Date;
  readonly cases: readonly { readonly status: string }[];
};

export type RawEvalRunFull = Omit<RawEvalRun, "cases"> & {
  readonly metrics: readonly RawEvalMetric[];
  readonly cases: readonly RawEvalCase[];
};

function parseCadence(value: string): EvalCadence {
  return EvalCadenceSchema.parse(value);
}

function parseEvalStatus(value: string): EvalStatus {
  return EvalStatusSchema.parse(value);
}

function parseComparator(value: string | null): EvalComparator | null {
  return value === null ? null : EvalComparatorSchema.parse(value);
}

function parseCaseStatus(value: string): EvalCaseStatus {
  return EvalCaseStatusSchema.parse(value);
}

export function isEvalStale(startedAt: Date, now: Date): boolean {
  return now.getTime() - startedAt.getTime() > EVAL_STALE_DAYS * MS_PER_DAY;
}

export function summarizeEvalRun(raw: RawEvalRun): EvalRunSummary {
  let passedCases = 0;
  let failedCases = 0;
  for (const item of raw.cases) {
    const status = parseCaseStatus(item.status);
    if (status === "passed") {
      passedCases += 1;
    } else if (status === "failed") {
      failedCases += 1;
    }
  }
  return {
    id: raw.id,
    suite: raw.suite,
    workspace: raw.workspace,
    cadence: parseCadence(raw.cadence),
    target: raw.target,
    commitSha: raw.commitSha,
    branch: raw.branch,
    status: parseEvalStatus(raw.status),
    primaryMetricName: raw.primaryMetricName,
    primaryMetricValue: raw.primaryMetricValue,
    primaryMetricUnit: raw.primaryMetricUnit,
    primaryThreshold: raw.primaryThreshold,
    durationMs: raw.durationMs,
    startedAt: raw.startedAt.toISOString(),
    s3Prefix: raw.s3Prefix,
    ingestedAt: raw.ingestedAt.toISOString(),
    caseCount: raw.cases.length,
    passedCases,
    failedCases,
  };
}

export function buildEvalSuiteSummaries(
  runs: readonly RawEvalRun[],
  now: Date,
  windowDays?: WindowDays,
): EvalSuiteSummary[] {
  const cutoffMs =
    windowDays === undefined
      ? Number.NEGATIVE_INFINITY
      : now.getTime() - windowDays * MS_PER_DAY;
  const bySuite = new Map<string, RawEvalRun[]>();
  for (const run of runs) {
    const existing = bySuite.get(run.suite);
    if (existing === undefined) {
      bySuite.set(run.suite, [run]);
    } else {
      existing.push(run);
    }
  }

  const summaries: EvalSuiteSummary[] = [];
  for (const [suite, suiteRuns] of bySuite.entries()) {
    const orderedAsc = [...suiteRuns].sort(
      (a, b) => a.startedAt.getTime() - b.startedAt.getTime(),
    );
    const latest = orderedAsc.at(-1);
    if (latest === undefined) {
      continue;
    }
    const windowedAsc = orderedAsc.filter(
      (item) => item.startedAt.getTime() >= cutoffMs,
    );
    summaries.push({
      suite,
      workspace: latest.workspace,
      cadence: parseCadence(latest.cadence),
      target: latest.target,
      latestRunId: latest.id,
      latestStatus: parseEvalStatus(latest.status),
      primaryMetricName: latest.primaryMetricName,
      primaryMetricValue: latest.primaryMetricValue,
      primaryMetricUnit: latest.primaryMetricUnit,
      primaryThreshold: latest.primaryThreshold,
      latestStartedAt: latest.startedAt.toISOString(),
      runCount: windowedAsc.length,
      stale: isEvalStale(latest.startedAt, now),
      trend: windowedAsc.map((item) => ({
        runId: item.id,
        startedAt: item.startedAt.toISOString(),
        value: item.primaryMetricValue,
        status: parseEvalStatus(item.status),
      })),
    });
  }

  return summaries.sort((a, b) => {
    if (a.cadence !== b.cadence) {
      return a.cadence === "scheduled" ? -1 : 1;
    }
    return a.suite.localeCompare(b.suite);
  });
}

export function buildEvalRunDetail(raw: RawEvalRunFull): EvalRunDetail {
  const metrics: EvalMetricRow[] = raw.metrics.map((metric) => ({
    id: metric.id,
    name: metric.name,
    value: metric.value,
    unit: metric.unit,
    threshold: metric.threshold,
    comparator: parseComparator(metric.comparator),
    passed: metric.passed,
  }));

  const cases: EvalCaseRow[] = raw.cases.map((item) => ({
    id: item.id,
    caseName: item.caseName,
    status: parseCaseStatus(item.status),
    score: item.score,
    durationMs: item.durationMs,
    detail: item.detail,
  }));

  return {
    run: summarizeEvalRun(raw),
    metrics,
    cases,
  };
}
