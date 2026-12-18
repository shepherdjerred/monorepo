import { z } from "zod";
import type { Database } from "#infrastructure/database.ts";
import {
  OWNERSHIP_KINDS,
  STALE_OWNERSHIP_RELEASED,
} from "#infrastructure/terminal-ownership.ts";
import {
  BuildSummarySchema,
  DeploymentSchema,
  DeploymentStatusSchema,
  IdentifierSchema,
  MonitorStateSchema,
} from "#shared/contract.ts";
import { RecoveryIntentSchema } from "#shared/recovery-intent.ts";
import type { RequestCount, TrpcProcedureCount } from "./request-counts.ts";

export type MetricsDatabase = Pick<
  Database,
  "deployment" | "build" | "workerVersion" | "environment" | "$queryRaw"
>;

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

const Value = z.number().nonnegative();
const StateSchema = z.object({
  outboxPending: Value,
  outboxAge: Value,
  locks: Value,
  lockAge: Value,
  recoveryRequired: Value,
  recoveriesPending: Value,
});
const RecoveryRequiredSchema = z.array(
  z.object({
    environment: IdentifierSchema,
    service: IdentifierSchema,
    selfHosted: z.boolean(),
    value: Value,
  }),
);
const EnvironmentValueSchema = z.array(
  z.object({ environment: IdentifierSchema, value: Value }),
);
const PlatformLockSchema = z
  .array(
    z.object({
      environment: IdentifierSchema,
      service: IdentifierSchema,
      status: DeploymentStatusSchema,
      recoveryRequired: z.boolean(),
      producerBarrier: z.boolean(),
      value: Value,
    }),
  )
  .max(1);
const ContentBarrierSchema = z.array(
  z.object({
    environment: IdentifierSchema,
    service: IdentifierSchema,
    intentStatus: RecoveryIntentSchema.shape.status,
    value: Value,
  }),
);

/**
 * The single shared-resources platform lock (T1), with its holder's status.
 * A running holder is ordinary; a recovery-required holder is already a
 * DeliveryRecoveryRequired alert; a content recovery holds it as the
 * journaled producer barrier until the producer is restored. Any other
 * holder stranded the lock, and every platform deployment stays queued.
 */
function platformLock(database: MetricsDatabase) {
  return database.$queryRaw`
    SELECT d."environmentId" AS environment, d."serviceId" AS service,
      d.status AS status, d."recoveryRequired" AS "recoveryRequired",
      EXISTS (SELECT 1 FROM "RecoveryIntent" r
        WHERE r."deploymentId" = d.id AND r.barrier IS NOT NULL
          AND r."barrierRestoredAt" IS NULL) AS "producerBarrier",
      GREATEST(EXTRACT(EPOCH FROM (now() - (p."createdAt" AT TIME ZONE 'UTC'))), 0)::float8 AS value
    FROM "PlatformLock" p JOIN "Deployment" d ON d.id = p."deploymentId"
  `;
}

/**
 * Journaled content-recovery producer barriers that have not yet restored
 * `temporal-delivery-worker`; while any row exists, every Delivery claim
 * answers BUSY (`requireNoContentBarrier`).
 */
function contentBarrierHeld(database: MetricsDatabase) {
  return database.$queryRaw`
    SELECT d."environmentId" AS environment, d."serviceId" AS service,
      r.status AS "intentStatus",
      MAX(GREATEST(EXTRACT(EPOCH FROM (now() - (
        COALESCE(
          (SELECT MIN(a."occurredAt") FROM "Audit" a
            WHERE a."entityId" = r.id AND a.action = 'content.recovery_barrier'),
          r."createdAt"
        ) AT TIME ZONE 'UTC'
      ))), 0))::float8 AS value
    FROM "RecoveryIntent" r JOIN "Deployment" d ON d.id = r."deploymentId"
    WHERE r.barrier IS NOT NULL AND r."barrierRestoredAt" IS NULL
    GROUP BY 1, 2, 3 ORDER BY 1, 2, 3
  `;
}

/**
 * Recovery-required deployments keep their ownership, so each one stalls the
 * self-hosted dispatch barrier (D8): a self-hosted holder blocks every claim,
 * and any holder blocks every self-hosted claim. One series per target makes
 * a new holder a new alert instead of an unchanged value on an old one.
 */
function recoveryRequired(database: MetricsDatabase) {
  return database.$queryRaw`
    SELECT d."environmentId" AS environment, d."serviceId" AS service,
      s."selfHosted" AS "selfHosted", count(*)::float8 AS value
    FROM "Deployment" d JOIN "Service" s ON s.id = d."serviceId"
    WHERE d."recoveryRequired" = true
    GROUP BY 1, 2, 3 ORDER BY 1, 2, 3
  `;
}

/**
 * How long each environment with a queued deployment has waited to dispatch.
 * A queued deployment waits from its outbox entry, written when it became
 * claimable. A newer set revision superseding a queued automatic request does
 * not restart the wait: a superseded request no later claim in its
 * environment served still counts from its own creation (D3).
 * Materialize the small per-environment sets so the planner does not repeat
 * the supersession history scan for every queued environment.
 */
function queuedWait(database: MetricsDatabase) {
  return database.$queryRaw`
    WITH queued AS MATERIALIZED (
      SELECT d."environmentId", MIN(o."createdAt") AS since
      FROM "Deployment" d JOIN "Outbox" o ON o."deploymentId" = d.id
      WHERE d.status = 'queued'
      GROUP BY 1
    ), latest_claim AS MATERIALIZED (
      SELECT c."environmentId", MAX(c."startedAt") AS latest
      FROM "Deployment" c JOIN queued q ON q."environmentId" = c."environmentId"
      GROUP BY 1
    ), superseded AS MATERIALIZED (
      SELECT d."environmentId", MIN(d."createdAt") AS since
      FROM "Deployment" d JOIN queued q ON q."environmentId" = d."environmentId"
      LEFT JOIN latest_claim l ON l."environmentId" = d."environmentId"
      WHERE d.status = 'canceled'
        AND (l.latest IS NULL OR l.latest <= d."createdAt")
        AND EXISTS (SELECT 1 FROM "Audit" a
          WHERE a."entityId" = d.id AND a.action = 'deployment.superseded')
      GROUP BY 1
    )
    SELECT q."environmentId" AS environment,
      GREATEST(EXTRACT(EPOCH FROM (now() - (LEAST(q.since, s.since) AT TIME ZONE 'UTC'))), 0)::float8 AS value
    FROM queued q LEFT JOIN superseded s ON s."environmentId" = q."environmentId"
    ORDER BY 1
  `;
}

/** Durable count of queued automatic requests a newer set revision canceled (D3). */
function superseded(database: MetricsDatabase) {
  return database.$queryRaw`
    SELECT d."environmentId" AS environment, count(*)::float8 AS value
    FROM "Deployment" d
    WHERE d.status = 'canceled' AND EXISTS (SELECT 1 FROM "Audit" a
      WHERE a."entityId" = d.id AND a.action = 'deployment.superseded')
    GROUP BY 1 ORDER BY 1
  `;
}

const StaleOwnershipSchema = z.array(
  z.object({ kind: z.enum(OWNERSHIP_KINDS), value: Value }),
);

/**
 * Ownership the dispatch tick's sweep released from a settled terminal
 * deployment. Finish and every settlement release it themselves, so each
 * count is a path that still leaks; the audit rows name the deployment.
 */
function staleOwnershipReleased(database: MetricsDatabase) {
  return database.$queryRaw`
    SELECT a.metadata->>'kind' AS kind, count(*)::float8 AS value
    FROM "Audit" a WHERE a.action = ${STALE_OWNERSHIP_RELEASED}
    GROUP BY 1 ORDER BY 1
  `;
}

/** Database gauges survive restarts; labels are closed enums, never request IDs. */
export async function deliveryMetrics(
  database: MetricsDatabase,
  runtime?: {
    retainablePendingQualifications?: RetainableQualificationCounts;
    requests?: readonly RequestCount[];
    trpcProcedures?: readonly TrpcProcedureCount[];
  },
): Promise<string> {
  const [
    deployments,
    builds,
    workers,
    raw,
    monitors,
    recoveries,
    waits,
    supersessions,
    platform,
    contentBarriers,
    staleOwnership,
  ] = await Promise.all([
    database.deployment.groupBy({
      by: ["status", "kind"],
      _count: { _all: true },
      orderBy: [{ status: "asc" }, { kind: "asc" }],
    }),
    database.build.groupBy({
      by: ["status", "sourceKind"],
      _count: { _all: true },
      orderBy: [{ status: "asc" }, { sourceKind: "asc" }],
    }),
    database.workerVersion.groupBy({
      by: ["replicas"],
      _count: { _all: true },
      orderBy: { replicas: "asc" },
    }),
    database.$queryRaw`
      SELECT
        (SELECT count(*)::float8 FROM "Outbox" o JOIN "Deployment" d ON d.id = o."deploymentId"
          WHERE o."submittedAt" IS NULL AND d.status NOT IN ('succeeded','failed','canceled')) AS "outboxPending",
        (SELECT GREATEST(COALESCE(EXTRACT(EPOCH FROM (now() - (MIN(o."createdAt") AT TIME ZONE 'UTC'))), 0), 0)::float8
          FROM "Outbox" o JOIN "Deployment" d ON d.id = o."deploymentId"
          WHERE o."submittedAt" IS NULL AND d.status NOT IN ('succeeded','failed','canceled')) AS "outboxAge",
        (SELECT count(*)::float8 FROM "TargetLock") AS locks,
        (SELECT GREATEST(COALESCE(EXTRACT(EPOCH FROM (now() - (MIN("acquiredAt") AT TIME ZONE 'UTC'))), 0), 0)::float8 FROM "TargetLock") AS "lockAge",
        (SELECT count(*)::float8 FROM "Deployment" WHERE "recoveryRequired" = true) AS "recoveryRequired",
        (SELECT count(*)::float8 FROM "RecoveryIntent" WHERE status = 'pending' OR
           (barrier IS NOT NULL AND "barrierRestoredAt" IS NULL)) AS "recoveriesPending"
    `,
    // One series per environment with an accepted selection (4.19).
    database.environment.findMany({
      where: { acceptedDeploymentId: { not: null } },
      select: {
        id: true,
        acceptedDeployment: { select: { monitorState: true } },
      },
      orderBy: { id: "asc" },
    }),
    recoveryRequired(database),
    queuedWait(database),
    superseded(database),
    platformLock(database),
    contentBarrierHeld(database),
    staleOwnershipReleased(database),
  ]);
  const [state] = z.array(StateSchema).length(1).parse(raw);
  if (state === undefined)
    throw new Error("Delivery metric query returned no state");
  const lines: string[] = [];
  function metric(
    name: string,
    help: string,
    samples: { labels?: Record<string, string>; value: number }[],
    type: "gauge" | "counter" = "gauge",
  ) {
    lines.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`);
    for (const sample of samples) {
      const labels = Object.entries(sample.labels ?? {})
        .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
        .join(",");
      lines.push(
        `${name}${labels === "" ? "" : `{${labels}}`} ${String(Value.parse(sample.value))}`,
      );
    }
  }
  metric(
    "delivery_deployments",
    "Recorded deployments by current result and operation kind.",
    deployments.map((row) => ({
      labels: {
        status: DeploymentStatusSchema.parse(row.status),
        kind: DeploymentSchema.shape.kind.parse(row.kind),
      },
      value: row._count._all,
    })),
  );
  metric(
    "delivery_builds",
    "Recorded artifact builds by qualification and original source kind.",
    builds.map((row) => ({
      labels: {
        status: BuildSummarySchema.shape.status.parse(row.status),
        source_kind: BuildSummarySchema.shape.sourceKind.parse(row.sourceKind),
      },
      value: row._count._all,
    })),
  );
  metric(
    "delivery_worker_hosts",
    "Retained worker records including zero-replica history.",
    workers.map((row) => ({
      labels: {
        desired_replicas: String(
          z.union([z.literal(0), z.literal(1)]).parse(row.replicas),
        ),
      },
      value: row._count._all,
    })),
  );
  metric(
    "delivery_monitor_state",
    "Monitor state of each environment's accepted selection (1 for its current state).",
    monitors.map((row) => ({
      labels: {
        environment: row.id,
        state: MonitorStateSchema.parse(row.acceptedDeployment?.monitorState),
      },
      value: 1,
    })),
  );
  // `service_id`, not `service`: the scrape's target label already owns `service`.
  metric(
    "delivery_recovery_required_deployments",
    "Recovery-required deployments by environment and catalog service; a self-hosted one holds the dispatch barrier (D8).",
    RecoveryRequiredSchema.parse(recoveries).map((row) => ({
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
    EnvironmentValueSchema.parse(waits).map((row) => ({
      labels: { environment: row.environment },
      value: row.value,
    })),
  );
  metric(
    "delivery_deployments_superseded_total",
    "Queued automatic deployments canceled before execution by a newer set revision.",
    EnvironmentValueSchema.parse(supersessions).map((row) => ({
      labels: { environment: row.environment },
      value: row.value,
    })),
    "counter",
  );
  metric(
    "delivery_platform_lock_held_seconds",
    "Age of the held shared-resources platform lock, labeled by its holder's environment, service, status, recovery state and content producer barrier; absent when free.",
    PlatformLockSchema.parse(platform).map((row) => ({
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
    ContentBarrierSchema.parse(contentBarriers).map((row) => ({
      labels: {
        environment: row.environment,
        service_id: row.service,
        intent_status: row.intentStatus,
      },
      value: row.value,
    })),
  );
  // Every kind is always present, so the first release is an increase.
  const released = StaleOwnershipSchema.parse(staleOwnership);
  metric(
    "delivery_stale_ownership_released_total",
    "Locks and active pointers the dispatch sweep released from settled terminal deployments, by ownership kind; any increase is a path that did not release them.",
    OWNERSHIP_KINDS.map((kind) => ({
      labels: { kind },
      value: released.find((row) => row.kind === kind)?.value ?? 0,
    })),
    "counter",
  );
  const retainableQualifications = runtime?.retainablePendingQualifications;
  metric(
    "delivery_retainable_pending_qualifications_total",
    "On-read CI qualifications of pending builds during latest-retainable lookups, by outcome.",
    RETAINABLE_QUALIFICATION_OUTCOMES.map((outcome) => ({
      labels: { outcome },
      value: retainableQualifications?.[outcome] ?? 0,
    })),
    "counter",
  );
  metric(
    "delivery_http_requests_total",
    "API requests served since start, by method, route pattern or tRPC procedure, and status.",
    (runtime?.requests ?? []).map(({ method, route, status, value }) => ({
      labels: { method, route, status },
      value,
    })),
    "counter",
  );
  metric(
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
    metric(name, help, [{ value }]);
  return `${lines.join("\n")}\n`;
}
