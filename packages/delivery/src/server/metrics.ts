import { OWNERSHIP_KINDS } from "#infrastructure/terminal-ownership.ts";
import {
  readDatabaseMetrics,
  type DatabaseMetricsSnapshot,
  type MetricsDatabase,
} from "./handlers/metrics-queries.ts";
import {
  createMetricEmitter,
  emitRuntimeAndScalarMetrics,
  type RetainableQualificationCounts,
  type RetainableQualificationOutcome,
  type RuntimeMetricsInput,
  type TransientDatabaseFailureCounts,
} from "./handlers/runtime-metrics.ts";
import type { TransientDatabaseFailureReason } from "./request-failure.ts";

const DEFAULT_METRICS_CACHE_TTL_MS = 5000;

export function createRetainableQualificationCounters() {
  const counts: Record<RetainableQualificationOutcome, number> = {
    pending: 0,
    verified: 0,
    failed: 0,
  };
  return {
    record(outcome: RetainableQualificationOutcome) {
      counts[outcome] += 1;
    },
    snapshot(): RetainableQualificationCounts {
      return { ...counts };
    },
  };
}

export function createTransientDatabaseFailureCounters() {
  const counts: Record<TransientDatabaseFailureReason, number> = {
    pool_timeout: 0,
    connection_closed: 0,
    database_unavailable: 0,
    transaction_timeout: 0,
    serialization_conflict: 0,
  };
  return {
    record(reason: TransientDatabaseFailureReason) {
      counts[reason] += 1;
    },
    snapshot(): TransientDatabaseFailureCounts {
      return { ...counts };
    },
  };
}

function renderDeliveryMetrics(
  snapshot: DatabaseMetricsSnapshot,
  runtime?: RuntimeMetricsInput,
): string {
  const { emit: metric, render } = createMetricEmitter();
  metric(
    "delivery_deployments",
    "Recorded deployments by current result and operation kind.",
    snapshot.deployments.map((row) => ({
      labels: { status: row.status, kind: row.kind },
      value: row.count,
    })),
  );
  metric(
    "delivery_builds",
    "Recorded artifact builds by qualification and original source kind.",
    snapshot.builds.map((row) => ({
      labels: { status: row.status, source_kind: row.sourceKind },
      value: row.count,
    })),
  );
  metric(
    "delivery_worker_hosts",
    "Retained worker records including zero-replica history.",
    snapshot.workers.map((row) => ({
      labels: { desired_replicas: String(row.replicas) },
      value: row.count,
    })),
  );
  metric(
    "delivery_monitor_state",
    "Monitor state of each environment's accepted selection (1 for its current state); a promotion source takes no newer automatic release while watching (D3).",
    snapshot.monitors.map((row) => ({
      labels: {
        environment: row.environment,
        state: row.state,
        promotion_source: String(row.promotionSource),
      },
      value: 1,
    })),
  );
  // `service_id`, not `service`: the scrape's target label already owns `service`.
  metric(
    "delivery_recovery_required_deployments",
    "Recovery-required deployments by environment and catalog service; a self-hosted one holds the dispatch barrier (D8).",
    snapshot.recoveries.map((row) => ({
      labels: {
        environment: row.environment,
        service_id: row.service,
        self_hosted: String(row.selfHosted),
      },
      value: row.value,
    })),
  );
  metric(
    "delivery_queued_oldest_seconds",
    "Per environment with a queued deployment, how long its oldest unserved request has waited, across supersession.",
    snapshot.waits.map((row) => ({
      labels: { environment: row.environment },
      value: row.value,
    })),
  );
  metric(
    "delivery_deployments_superseded_total",
    "Queued automatic deployments canceled before execution by a newer set revision.",
    snapshot.supersessions.map((row) => ({
      labels: { environment: row.environment },
      value: row.value,
    })),
    "counter",
  );
  metric(
    "delivery_platform_lock_held_seconds",
    "Age of the held shared-resources platform lock, labeled by its holder's environment, service, status, recovery state and content producer barrier; absent when free.",
    snapshot.platform.map((row) => ({
      labels: {
        environment: row.environment,
        service_id: row.service,
        holder_status: row.status,
        recovery_required: String(row.recoveryRequired),
        producer_barrier: String(row.producerBarrier),
      },
      value: row.value,
    })),
  );
  metric(
    "delivery_content_barrier_held_seconds",
    "Age of an unrestored content-recovery producer barrier, labeled by target environment, service and recovery intent status; absent when free.",
    snapshot.contentBarriers.map((row) => ({
      labels: {
        environment: row.environment,
        service_id: row.service,
        intent_status: row.intentStatus,
      },
      value: row.value,
    })),
  );
  metric(
    "delivery_desired_version_lag_seconds",
    "Age of the desired version set an automatic, approval-free environment lags behind with no active or queued deployment; absent when caught up or intentionally held.",
    snapshot.desiredLag.map((row) => ({
      labels: {
        environment: row.environment,
        service_id: row.service,
      },
      value: row.value,
    })),
  );
  // Every kind is always present, so the first release is an increase.
  metric(
    "delivery_stale_ownership_released_total",
    "Locks and active pointers the dispatch sweep released from settled terminal deployments, by ownership kind; any increase is a path that did not release them.",
    OWNERSHIP_KINDS.map((kind) => ({
      labels: { kind },
      value:
        snapshot.staleOwnership.find((row) => row.kind === kind)?.value ?? 0,
    })),
    "counter",
  );
  emitRuntimeAndScalarMetrics(metric, snapshot.state, runtime);
  return render();
}

/** Database gauges survive restarts; labels are closed enums, never request IDs. */
export async function deliveryMetrics(
  database: MetricsDatabase,
  runtime?: RuntimeMetricsInput,
): Promise<string> {
  return renderDeliveryMetrics(await readDatabaseMetrics(database), runtime);
}

/**
 * Caches the database-backed gauge snapshot for a short window and coalesces
 * concurrent scrapes, while always rendering fresh in-process runtime counters.
 */
export function createDeliveryMetricsScraper(
  database: MetricsDatabase,
  options?: {
    readonly cacheTtlMs?: number;
    readonly now?: () => number;
  },
) {
  const cacheTtlMs = options?.cacheTtlMs ?? DEFAULT_METRICS_CACHE_TTL_MS;
  const now = options?.now ?? (() => Date.now());
  let cached:
    | { readonly snapshot: DatabaseMetricsSnapshot; readonly expiresAt: number }
    | undefined;
  let inFlight: Promise<DatabaseMetricsSnapshot> | undefined;

  async function refreshSnapshot(): Promise<DatabaseMetricsSnapshot> {
    try {
      const snapshot = await readDatabaseMetrics(database);
      cached = { snapshot, expiresAt: now() + cacheTtlMs };
      return snapshot;
    } finally {
      inFlight = undefined;
    }
  }

  async function currentSnapshot(): Promise<DatabaseMetricsSnapshot> {
    if (cached !== undefined && now() < cached.expiresAt) {
      return cached.snapshot;
    }
    if (inFlight !== undefined) {
      return inFlight;
    }
    const load = refreshSnapshot();
    inFlight = load;
    return load;
  }

  return async (runtime?: RuntimeMetricsInput): Promise<string> =>
    renderDeliveryMetrics(await currentSnapshot(), runtime);
}
