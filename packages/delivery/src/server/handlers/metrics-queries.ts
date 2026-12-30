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

function desiredVersionLag(database: Pick<Database, "$queryRaw">) {
  return database.$queryRaw`
    WITH root_desired AS MATERIALIZED (
      SELECT DISTINCT ON (vs."serviceId") vs."serviceId", vs.id AS desired_id, vs.revision AS desired_revision, vs."createdAt" AS desired_since
      FROM "VersionSet" vs JOIN "Service" s ON s.id = vs."serviceId"
      WHERE vs.lineage = s.lineage AND vs.automatic = true
      ORDER BY vs."serviceId", vs."orderMajor" DESC NULLS LAST, vs."orderMinor" DESC NULLS LAST, vs.revision DESC
    ), candidates AS (
      SELECT e.id AS environment, e."serviceId" AS service, e."acceptedVersionSetRevisionId" AS accepted_id, e."automaticSuppressedThroughRevision" AS suppressed_through,
        CASE WHEN e."promotionSourceEnvironmentId" IS NULL THEN rd.desired_id WHEN src_d."monitorState" IN ('unmonitored', 'settled') THEN src."acceptedVersionSetRevisionId" END AS desired_id,
        CASE WHEN e."promotionSourceEnvironmentId" IS NULL THEN rd.desired_revision WHEN src_d."monitorState" IN ('unmonitored', 'settled') THEN src_vs.revision END AS desired_revision,
        CASE WHEN e."promotionSourceEnvironmentId" IS NULL THEN rd.desired_since WHEN src_d."monitorState" IN ('unmonitored', 'settled') THEN COALESCE(src_d."monitorSettledAt", src_d."finishedAt", src_d."createdAt") END AS desired_since
      FROM "Environment" e JOIN "Service" s ON s.id = e."serviceId" JOIN "Pipeline" p ON p.id = e."pipelineRevisionId"
      LEFT JOIN "Deployment" acc_d ON acc_d.id = e."acceptedDeploymentId"
      LEFT JOIN root_desired rd ON e."promotionSourceEnvironmentId" IS NULL AND rd."serviceId" = e."serviceId"
      LEFT JOIN "Environment" src ON src.id = e."promotionSourceEnvironmentId"
      LEFT JOIN "Deployment" src_d ON src_d.id = src."acceptedDeploymentId"
      LEFT JOIN "VersionSet" src_vs ON src_vs.id = src."acceptedVersionSetRevisionId"
      WHERE e.lifecycle = 'active' AND s.lifecycle = 'active' AND e.automatic = true AND e."approvalPolicy" = 'none'
        AND e."activeDeploymentId" IS NULL AND p.definition->>'kind' NOT IN ('operator-run', 'manual')
        AND COALESCE(acc_d."monitorState", 'unmonitored') <> 'alarmed'
        AND NOT (COALESCE(acc_d."monitorState", 'unmonitored') = 'watching' AND EXISTS (SELECT 1 FROM "Environment" child WHERE child."promotionSourceEnvironmentId" = e.id AND child.lifecycle = 'active'))
        AND NOT EXISTS (SELECT 1 FROM "Deployment" d WHERE d."environmentId" = e.id AND d.status IN ('queued', 'running', 'awaiting_approval'))
    )
    SELECT environment, service, GREATEST(EXTRACT(EPOCH FROM (now() - (desired_since AT TIME ZONE 'UTC'))), 0)::float8 AS value
    FROM candidates
    WHERE desired_id IS NOT NULL AND desired_since IS NOT NULL AND desired_id IS DISTINCT FROM accepted_id
      AND (desired_revision IS NULL OR desired_revision > suppressed_through)
    ORDER BY 1`;
}

export type MetricsDatabase = Pick<
  Database,
  "deployment" | "build" | "workerVersion" | "environment" | "$queryRaw"
>;

const Value = z.number().nonnegative();
const DesiredVersionLagSchema = z.array(
  z.object({
    environment: IdentifierSchema,
    service: IdentifierSchema,
    value: Value,
  }),
);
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
const StaleOwnershipSchema = z.array(
  z.object({ kind: z.enum(OWNERSHIP_KINDS), value: Value }),
);

export type DatabaseMetricsSnapshot = {
  readonly deployments: readonly {
    readonly status: z.infer<typeof DeploymentStatusSchema>;
    readonly kind: z.infer<typeof DeploymentSchema.shape.kind>;
    readonly count: number;
  }[];
  readonly builds: readonly {
    readonly status: z.infer<typeof BuildSummarySchema.shape.status>;
    readonly sourceKind: z.infer<typeof BuildSummarySchema.shape.sourceKind>;
    readonly count: number;
  }[];
  readonly workers: readonly {
    readonly replicas: 0 | 1;
    readonly count: number;
  }[];
  readonly state: z.infer<typeof StateSchema>;
  readonly monitors: readonly {
    readonly environment: string;
    readonly state: z.infer<typeof MonitorStateSchema>;
    readonly promotionSource: boolean;
  }[];
  readonly recoveries: z.infer<typeof RecoveryRequiredSchema>;
  readonly waits: z.infer<typeof EnvironmentValueSchema>;
  readonly supersessions: z.infer<typeof EnvironmentValueSchema>;
  readonly platform: z.infer<typeof PlatformLockSchema>;
  readonly contentBarriers: z.infer<typeof ContentBarrierSchema>;
  readonly staleOwnership: z.infer<typeof StaleOwnershipSchema>;
  readonly desiredLag: z.infer<typeof DesiredVersionLagSchema>;
};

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

/**
 * One state per environment with an accepted selection. Another active
 * environment promoting from it is what holds its automatic releases while it
 * is watched (D3).
 */
function monitorStates(
  environments: readonly {
    id: string;
    lifecycle: string;
    promotionSourceEnvironmentId: string | null;
    acceptedDeployment: { monitorState: string | null } | null;
  }[],
) {
  const sources = new Set(
    environments
      .filter((row) => row.lifecycle === "active")
      .map((row) => row.promotionSourceEnvironmentId),
  );
  return environments.flatMap((row) =>
    row.acceptedDeployment === null
      ? []
      : [
          {
            environment: row.id,
            state: MonitorStateSchema.parse(
              row.acceptedDeployment.monitorState,
            ),
            promotionSource: sources.has(row.id),
          },
        ],
  );
}

export async function readDatabaseMetrics(
  database: MetricsDatabase,
): Promise<DatabaseMetricsSnapshot> {
  // Bound scrape concurrency to <= 3 simultaneous DB connections so rapid
  // Prometheus scrapes never saturate the shared PostgreSQL pool.
  const [deployments, builds, workers] = await Promise.all([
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
  ]);
  const [raw, monitors, recoveries] = await Promise.all([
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
    // Accepted selections (4.19), and the edges that make one a promotion source.
    database.environment.findMany({
      where: {
        OR: [
          { acceptedDeploymentId: { not: null } },
          { promotionSourceEnvironmentId: { not: null } },
        ],
      },
      select: {
        id: true,
        lifecycle: true,
        promotionSourceEnvironmentId: true,
        acceptedDeployment: { select: { monitorState: true } },
      },
      orderBy: { id: "asc" },
    }),
    recoveryRequired(database),
  ]);
  const [waits, supersessions, platform] = await Promise.all([
    queuedWait(database),
    superseded(database),
    platformLock(database),
  ]);
  const [contentBarriers, staleOwnership, desiredLag] = await Promise.all([
    contentBarrierHeld(database),
    staleOwnershipReleased(database),
    desiredVersionLag(database),
  ]);
  const [state] = z.array(StateSchema).length(1).parse(raw);
  if (state === undefined)
    throw new Error("Delivery metric query returned no state");
  return {
    deployments: deployments.map((row) => ({
      status: DeploymentStatusSchema.parse(row.status),
      kind: DeploymentSchema.shape.kind.parse(row.kind),
      count: row._count._all,
    })),
    builds: builds.map((row) => ({
      status: BuildSummarySchema.shape.status.parse(row.status),
      sourceKind: BuildSummarySchema.shape.sourceKind.parse(row.sourceKind),
      count: row._count._all,
    })),
    workers: workers.map((row) => ({
      replicas: z.union([z.literal(0), z.literal(1)]).parse(row.replicas),
      count: row._count._all,
    })),
    state,
    monitors: monitorStates(monitors),
    recoveries: RecoveryRequiredSchema.parse(recoveries),
    waits: EnvironmentValueSchema.parse(waits),
    supersessions: EnvironmentValueSchema.parse(supersessions),
    platform: PlatformLockSchema.parse(platform),
    contentBarriers: ContentBarrierSchema.parse(contentBarriers),
    staleOwnership: StaleOwnershipSchema.parse(staleOwnership),
    desiredLag: DesiredVersionLagSchema.parse(desiredLag),
  };
}
