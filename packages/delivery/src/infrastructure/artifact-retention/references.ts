import { z } from "zod";
import { Prisma } from "#generated/prisma/client.ts";
import { DeliveryError } from "#domain/error.ts";
import type { ArchiveReference } from "#domain/artifact-retention.ts";
import type { Database } from "#infrastructure/database.ts";
import type { Transaction } from "#infrastructure/delivery-data.ts";
import { ACCEPTING_KINDS } from "#infrastructure/selection/source-acceptance.ts";
import {
  RETENTION_BUCKET,
  RETENTION_MINIMUM_AGE_DAYS,
  RetentionReasonSchema,
} from "#shared/artifact-retention-contract.ts";

const ReferenceRowsSchema = z.array(
  z.object({
    uri: z.string(),
    digests: z.array(z.string()).min(1),
    stores: z.array(z.string()).min(1),
    registeredAt: z.date(),
    reasons: z.array(RetentionReasonSchema),
  }),
);

/**
 * Every registered archive in the bucket with each reason it must stay.
 *
 * - `environment`: a desired, observed or accepted set.
 * - `held-deployment`: the set, and the set it would restore, of a deployment
 *   that is not terminal, needs recovery, or still holds a lock, an unsent
 *   dispatch, an environment, or a recovery intent. A status this query does
 *   not know counts as not terminal.
 * - `accepted`: a rollback source (D9): a set that was an environment's
 *   accepted one within the rollback window, counted from when its
 *   replacement was accepted. Whatever their age, the current accepted set and
 *   the last different one before it also stay.
 * - `live-set`: what automatic selection and `latest-qualified` choose next.
 * - `open-build`: a build that can still compose a set: unsettled, newer than
 *   the live set, without an order key, or in a service with no live set.
 * - `recent`: composed, deployed, registered or selected within the minimum
 *   age, whatever the archive's own age.
 *
 * Reasons fold by URI, because reproduced bytes give many artifact rows one
 * content-addressed object.
 */
export async function archiveReferences(
  tx: Transaction | Database,
  options: { rollbackWindowDays: number; uris?: readonly string[] },
): Promise<ArchiveReference[]> {
  const listed =
    options.uris === undefined
      ? Prisma.sql`a.store = ${RETENTION_BUCKET} OR a.uri LIKE '%delivery-artifacts/%'`
      : Prisma.sql`a.uri = ANY(${[...options.uris]}::text[])`;
  return ReferenceRowsSchema.parse(
    await tx.$queryRaw`
WITH cutoff AS (
  SELECT (now() AT TIME ZONE 'UTC') - make_interval(days => ${RETENTION_MINIMUM_AGE_DAYS}::int) AS at
),
acceptance AS (
  SELECT d."environmentId" AS environment, d."versionSetRevisionId" AS set_id, d."finishedAt" AS began,
    lead(d."finishedAt") OVER per_environment AS ended,
    last_value(d."versionSetRevisionId") OVER (per_environment ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING) AS current_set
  FROM "Deployment" d
  WHERE d.status = 'succeeded' AND d.kind = ANY(${ACCEPTING_KINDS}::text[])
  WINDOW per_environment AS (PARTITION BY d."environmentId" ORDER BY d."finishedAt" NULLS LAST, d."createdAt")
),
previous AS (
  SELECT DISTINCT ON (environment) set_id FROM acceptance WHERE set_id <> current_set
  ORDER BY environment, began DESC NULLS FIRST
),
live AS (
  SELECT DISTINCT ON (s.id) s.id AS service, v.id AS set_id, v."orderMajor" AS major
  FROM "Service" s
  JOIN "VersionSet" v ON v."serviceId" = s.id AND v.lineage = s.lineage AND v.automatic
  ORDER BY s.id, v."orderMajor" DESC NULLS LAST, v."orderMinor" DESC NULLS LAST, v.revision DESC
),
newest AS (
  SELECT DISTINCT ON ("serviceId", "qualifiedBuildId" IS NULL) id
  FROM "VersionSet" WHERE automatic
  ORDER BY "serviceId", "qualifiedBuildId" IS NULL, "orderMajor" DESC NULLS LAST, "orderMinor" DESC NULLS LAST, revision DESC
),
held AS (
  SELECT id FROM "Deployment"
    WHERE status NOT IN ('succeeded', 'failed', 'canceled') OR "recoveryRequired"
  UNION SELECT "activeDeploymentId" FROM "Environment" WHERE "activeDeploymentId" IS NOT NULL
  UNION SELECT "deploymentId" FROM "TargetLock"
  UNION SELECT "deploymentId" FROM "PlatformLock"
  UNION SELECT "deploymentId" FROM "Outbox" WHERE "submittedAt" IS NULL
  UNION SELECT "deploymentId" FROM "RecoveryIntent"
    WHERE status NOT IN ('succeeded', 'failed') OR (barrier IS NOT NULL AND "barrierRestoredAt" IS NULL)
),
open_build AS (
  SELECT b.id FROM "Build" b LEFT JOIN live l ON l.service = b."serviceId"
  WHERE b.status NOT IN ('verified', 'failed')
    OR (b.status = 'verified' AND (l.major IS NULL OR b."pipelineNumber" IS NULL OR b."pipelineNumber" > l.major))
),
sets(reason, id) AS (
  SELECT 'environment', x.id FROM "Environment" e
    CROSS JOIN LATERAL (VALUES (e."desiredVersionSetRevisionId"), (e."observedVersionSetRevisionId"), (e."acceptedVersionSetRevisionId")) x(id)
  UNION SELECT 'held-deployment', x.id FROM held h JOIN "Deployment" d ON d.id = h.id
    CROSS JOIN LATERAL (VALUES (d."versionSetRevisionId"), (d."previousAcceptedVersionSetRevisionId")) x(id)
  UNION SELECT 'accepted', set_id FROM acceptance
    WHERE ended IS NULL OR ended > (now() AT TIME ZONE 'UTC') - make_interval(days => ${options.rollbackWindowDays}::int)
  UNION SELECT 'accepted', set_id FROM previous
  UNION SELECT 'live-set', set_id FROM live
  UNION SELECT 'live-set', id FROM newest
  UNION SELECT 'recent', d."versionSetRevisionId" FROM "Deployment" d, cutoff
    WHERE d."createdAt" > cutoff.at OR d."finishedAt" > cutoff.at
  UNION SELECT 'recent', v.id FROM "VersionSet" v, cutoff WHERE v."createdAt" > cutoff.at
),
refs(reason, artifact) AS (
  SELECT DISTINCT s.reason, e."artifactId" FROM sets s JOIN "VersionSetEntry" e ON e."revisionId" = s.id
  UNION ALL SELECT 'platform', "artifactId" FROM "PlatformArtifactReference"
  UNION ALL SELECT 'worker', "artifactId" FROM "WorkerVersion"
  UNION ALL SELECT 'forum-baseline', x.id FROM "ForumBaselineIntent" f
    CROSS JOIN LATERAL (VALUES (f."imageArtifactId"), (f."bundleArtifactId")) x(id)
  UNION ALL SELECT 'open-build', a.id FROM "Artifact" a JOIN open_build o ON o.id = a."buildId"
  UNION ALL SELECT 'open-build', s."artifactId" FROM "BuildArtifactSelection" s JOIN open_build o ON o.id = s."buildId"
  UNION ALL SELECT 'recent', a.id FROM "Artifact" a, cutoff WHERE a."createdAt" > cutoff.at
  UNION ALL SELECT 'recent', s."artifactId" FROM "BuildArtifactSelection" s
    JOIN "Build" b ON b.id = s."buildId", cutoff WHERE b."createdAt" > cutoff.at
)
SELECT a.uri,
  array_agg(DISTINCT a.digest) AS digests,
  array_agg(DISTINCT a.store) AS stores,
  max(a."createdAt") AS "registeredAt",
  coalesce(array_agg(DISTINCT r.reason) FILTER (WHERE r.reason IS NOT NULL), '{}') AS reasons
FROM "Artifact" a LEFT JOIN refs r ON r.artifact = a.id
WHERE ${listed}
GROUP BY a.uri`,
  );
}

/**
 * Why each of these sets can no longer be deployed: one of its archives has no
 * reason left to stay, so the retention pass may delete it, or has. The answer
 * comes from the same query that decides deletion, because Delivery cannot see
 * the bucket.
 */
export async function expiredArchives(
  tx: Transaction | Database,
  options: { rollbackWindowDays: number; setIds: readonly string[] },
): Promise<Map<string, string>> {
  const entries = await tx.versionSetEntry.findMany({
    where: {
      revisionId: { in: [...new Set(options.setIds)] },
      artifact: { store: RETENTION_BUCKET },
    },
    select: {
      revisionId: true,
      component: true,
      artifact: { select: { uri: true } },
    },
    orderBy: { component: "asc" },
  });
  const expired = await expiredUris(tx, {
    rollbackWindowDays: options.rollbackWindowDays,
    uris: entries.map(({ artifact }) => artifact.uri),
  });
  return new Map(
    entries
      .filter(({ artifact }) => expired.has(artifact.uri))
      .map(({ revisionId, component }) => [
        revisionId,
        expiry(component, options.rollbackWindowDays),
      ]),
  );
}

async function expiredUris(
  tx: Transaction | Database,
  options: { rollbackWindowDays: number; uris: readonly string[] },
): Promise<ReadonlySet<string>> {
  if (options.uris.length === 0) return new Set();
  const references = await archiveReferences(tx, options);
  return new Set(
    references
      .filter(({ reasons }) => reasons.length === 0)
      .map(({ uri }) => uri),
  );
}

function expiry(component: string, rollbackWindowDays: number): string {
  return `${component} is past the ${String(rollbackWindowDays)}-day rollback window, so its archive may be deleted (A6); build it again from source`;
}

/** Refuses to select an archive the retention pass may already have deleted. */
export async function requireRetainedArchives(
  tx: Transaction,
  options: {
    rollbackWindowDays: number;
    setIds?: readonly string[];
    artifactIds?: readonly string[];
  },
): Promise<void> {
  const { rollbackWindowDays, setIds = [], artifactIds = [] } = options;
  const artifacts = await tx.artifact.findMany({
    where: {
      store: RETENTION_BUCKET,
      OR: [
        { id: { in: [...artifactIds] } },
        { entries: { some: { revisionId: { in: [...setIds] } } } },
      ],
    },
    select: { uri: true, component: true },
    orderBy: { component: "asc" },
  });
  const expired = await expiredUris(tx, {
    rollbackWindowDays,
    uris: artifacts.map(({ uri }) => uri),
  });
  const first = artifacts.find(({ uri }) => expired.has(uri));
  if (first !== undefined)
    throw new DeliveryError(
      "INVALID",
      expiry(first.component, rollbackWindowDays),
    );
}
