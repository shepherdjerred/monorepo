import { z } from "zod";
import type {
  RequestCount,
  TrpcProcedureCount,
} from "#server/request-counts.ts";
import {
  TRANSIENT_DATABASE_FAILURE_REASONS,
  type TransientDatabaseFailureReason,
} from "#server/request-failure.ts";

export const RETAINABLE_QUALIFICATION_OUTCOMES = [
  "pending",
  "verified",
  "failed",
] as const;
export type RetainableQualificationOutcome =
  (typeof RETAINABLE_QUALIFICATION_OUTCOMES)[number];
export type RetainableQualificationCounts = Readonly<
  Record<RetainableQualificationOutcome, number>
>;
export type TransientDatabaseFailureCounts = Readonly<
  Record<TransientDatabaseFailureReason, number>
>;

const MetricValue = z.number().nonnegative();

export type MetricEmitter = (
  name: string,
  help: string,
  samples: { labels?: Record<string, string>; value: number }[],
  type?: "gauge" | "counter",
) => void;

export function createMetricEmitter() {
  const lines: string[] = [];
  const emit: MetricEmitter = (name, help, samples, type = "gauge") => {
    lines.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`);
    for (const sample of samples) {
      const labels = Object.entries(sample.labels ?? {})
        .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
        .join(",");
      lines.push(
        `${name}${labels === "" ? "" : `{${labels}}`} ${String(MetricValue.parse(sample.value))}`,
      );
    }
  };
  return { emit, render: () => `${lines.join("\n")}\n` };
}

export type RuntimeMetricsInput = {
  retainablePendingQualifications?: RetainableQualificationCounts;
  transientDatabaseFailures?: TransientDatabaseFailureCounts;
  requests?: readonly RequestCount[];
  trpcProcedures?: readonly TrpcProcedureCount[];
};

export type ScalarMetricState = {
  outboxPending: number;
  outboxAge: number;
  locks: number;
  lockAge: number;
  recoveryRequired: number;
  recoveriesPending: number;
};

/** Emits runtime request/tRPC counters and scalar operational gauges. */
export function emitRuntimeAndScalarMetrics(
  emit: MetricEmitter,
  state: ScalarMetricState,
  runtime?: RuntimeMetricsInput,
) {
  const retainableQualifications = runtime?.retainablePendingQualifications;
  emit(
    "delivery_retainable_pending_qualifications_total",
    "On-read CI qualifications of pending builds during latest-retainable lookups, by outcome.",
    RETAINABLE_QUALIFICATION_OUTCOMES.map((outcome) => ({
      labels: { outcome },
      value: retainableQualifications?.[outcome] ?? 0,
    })),
    "counter",
  );
  const transientDatabaseFailures = runtime?.transientDatabaseFailures;
  emit(
    "delivery_transient_database_failures_total",
    "Requests answered 503 UNAVAILABLE due to transient database pool or connection failures, by reason.",
    TRANSIENT_DATABASE_FAILURE_REASONS.map((reason) => ({
      labels: { reason },
      value: transientDatabaseFailures?.[reason] ?? 0,
    })),
    "counter",
  );
  emit(
    "delivery_http_requests_total",
    "API requests served since start, by method, route pattern or tRPC procedure, and status.",
    (runtime?.requests ?? []).map(({ method, route, status, value }) => ({
      labels: { method, route, status },
      value,
    })),
    "counter",
  );
  emit(
    "delivery_trpc_procedures_total",
    "tRPC procedure invocations served since start, by procedure path, type, and outcome.",
    (runtime?.trpcProcedures ?? []).map(
      ({ procedure, type, result, value }) => ({
        labels: { procedure, type, result },
        value,
      }),
    ),
    "counter",
  );
  for (const [name, help, value] of [
    [
      "delivery_outbox_pending",
      "Nonterminal deployment submissions awaiting durable acknowledgement.",
      state.outboxPending,
    ],
    [
      "delivery_outbox_oldest_seconds",
      "Age of the oldest unacknowledged nonterminal deployment submission.",
      state.outboxAge,
    ],
    [
      "delivery_application_locks",
      "Held target instance locks (model T1).",
      state.locks,
    ],
    [
      "delivery_application_lock_oldest_seconds",
      "Age of the oldest held target instance lock.",
      state.lockAge,
    ],
    [
      "delivery_recovery_required",
      "Deployments requiring independent external-state inspection.",
      state.recoveryRequired,
    ],
    [
      "delivery_independent_recoveries_pending",
      "Independent recovery intents or journaled producer restorations still requiring settlement.",
      state.recoveriesPending,
    ],
  ] as const)
    emit(name, help, [{ value }]);
}
