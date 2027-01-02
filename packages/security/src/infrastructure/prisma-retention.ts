import { Prisma, type PrismaClient } from "#generated/prisma/client.ts";
import type {
  PruneRetentionParams,
  PruneRetentionResult,
} from "#infrastructure/repository.ts";

type Tx = Prisma.TransactionClient;
type CategoryResult = PruneRetentionResult["scans"];

const TRANSACTION_OPTIONS = { timeout: 15_000, maxWait: 15_000 } as const;

type CountRow = { readonly count: number };
type IdRow = { readonly id: string };
type DeletedRow = { readonly id: string; readonly project_id: string };
type ExistsRow = { readonly has_more: boolean };

const EMPTY_CATEGORY: CategoryResult = {
  eligibleCount: 0,
  deletedCount: 0,
  hasMore: false,
  sampleIds: [],
  affectedProjectIds: [],
};

function findingsEligibilitySql(params: PruneRetentionParams): Prisma.Sql {
  const projectFilter =
    params.projectId === undefined
      ? Prisma.empty
      : Prisma.sql`AND f.project_id = ${params.projectId}::uuid`;
  const excludeFilter =
    params.excludeIds.length === 0
      ? Prisma.empty
      : Prisma.sql`AND NOT (f.id = ANY(${[...params.excludeIds]}::uuid[]))`;
  return Prisma.sql`
    f.updated_at < ${params.cutoff}
    AND COALESCE(f.fingerprint, '') NOT LIKE 'trivy:img:%'
    AND COALESCE(f.fingerprint, '') NOT LIKE 'trivy:fs:%'
    AND f.decisions = '[]'::jsonb
    AND f.status IN ('fixed', 'false_positive')
    AND (f.tracker_issue_key IS NULL OR BTRIM(f.tracker_issue_key) = '')
    ${projectFilter}
    ${excludeFilter}
  `;
}

function scansEligibilitySql(params: PruneRetentionParams): Prisma.Sql {
  const projectFilter =
    params.projectId === undefined
      ? Prisma.empty
      : Prisma.sql`AND s.project_id = ${params.projectId}::uuid`;
  const excludeFilter =
    params.excludeIds.length === 0
      ? Prisma.empty
      : Prisma.sql`AND NOT (s.id = ANY(${[...params.excludeIds]}::uuid[]))`;
  return Prisma.sql`
    s.finished_at IS NOT NULL
    AND s.finished_at < ${params.cutoff}
    AND EXISTS (
      SELECT 1 FROM scans newer
      WHERE newer.project_id = s.project_id
        AND newer.kind = s.kind
        AND (newer.started_at, newer.created_at, newer.id) > (s.started_at, s.created_at, s.id)
    )
    AND NOT EXISTS (
      SELECT 1 FROM findings f
      WHERE f.scan_id = s.id
        AND (
          f.status IN ('open', 'in_progress', 'accepted_risk')
          OR f.fingerprint LIKE 'trivy:img:%' OR f.fingerprint LIKE 'trivy:fs:%'
          OR f.decisions <> '[]'::jsonb
          OR (f.tracker_issue_key IS NOT NULL AND BTRIM(f.tracker_issue_key) <> '')
        )
    )
    ${projectFilter}
    ${excludeFilter}
  `;
}

function toDryRunCategory(
  countRows: readonly CountRow[],
  sampleRows: readonly IdRow[],
  batchSize: number,
): CategoryResult {
  const eligibleCount = countRows[0]?.count ?? 0;
  return {
    eligibleCount,
    deletedCount: 0,
    hasMore: eligibleCount > batchSize,
    sampleIds: sampleRows.map((row) => row.id),
    affectedProjectIds: [],
  };
}

function toExecutedCategory(
  eligibleCount: number,
  deleted: readonly DeletedRow[],
  remaining: readonly ExistsRow[],
  sampleLimit: number,
): CategoryResult {
  return {
    eligibleCount,
    deletedCount: deleted.length,
    hasMore: remaining[0]?.has_more ?? false,
    sampleIds: deleted.slice(0, sampleLimit).map((row) => row.id),
    affectedProjectIds: [...new Set(deleted.map((row) => row.project_id))],
  };
}

async function dryRunFindings(
  prisma: PrismaClient,
  params: PruneRetentionParams,
): Promise<CategoryResult> {
  const where = findingsEligibilitySql(params);
  const limit = Math.min(params.batchSize, params.sampleLimit);
  const [countRows, sampleRows] = await Promise.all([
    prisma.$queryRaw<
      CountRow[]
    >`SELECT COUNT(*)::int AS count FROM findings f WHERE ${where}`,
    prisma.$queryRaw<IdRow[]>`
      SELECT f.id FROM findings f
      WHERE ${where}
      ORDER BY f.updated_at ASC, f.id ASC
      LIMIT ${limit}
    `,
  ]);
  return toDryRunCategory(countRows, sampleRows, params.batchSize);
}

async function dryRunScans(
  prisma: PrismaClient,
  params: PruneRetentionParams,
): Promise<CategoryResult> {
  const where = scansEligibilitySql(params);
  const limit = Math.min(params.batchSize, params.sampleLimit);
  const [countRows, sampleRows] = await Promise.all([
    prisma.$queryRaw<
      CountRow[]
    >`SELECT COUNT(*)::int AS count FROM scans s WHERE ${where}`,
    prisma.$queryRaw<IdRow[]>`
      SELECT s.id FROM scans s
      WHERE ${where}
      ORDER BY s.finished_at ASC, s.id ASC
      LIMIT ${limit}
    `,
  ]);
  return toDryRunCategory(countRows, sampleRows, params.batchSize);
}

async function executeFindingsBatch(
  tx: Tx,
  params: PruneRetentionParams,
): Promise<CategoryResult> {
  const where = findingsEligibilitySql(params);
  const countRows = await tx.$queryRaw<
    CountRow[]
  >`SELECT COUNT(*)::int AS count FROM findings f WHERE ${where}`;
  const eligibleCount = countRows[0]?.count ?? 0;
  if (eligibleCount === 0) return EMPTY_CATEGORY;

  const locked = await tx.$queryRaw<IdRow[]>`
    SELECT f.id FROM findings f
    WHERE ${where}
    ORDER BY f.updated_at ASC, f.id ASC
    LIMIT ${params.batchSize}
    FOR UPDATE SKIP LOCKED
  `;
  const lockedIds = locked.map((row) => row.id);
  const deleted =
    lockedIds.length === 0
      ? []
      : await tx.$queryRaw<DeletedRow[]>`
          DELETE FROM findings f
          WHERE f.id = ANY(${lockedIds}::uuid[])
            AND ${where}
          RETURNING f.id, f.project_id
        `;
  const remaining = await tx.$queryRaw<
    ExistsRow[]
  >`SELECT EXISTS (SELECT 1 FROM findings f WHERE ${where}) AS has_more`;
  return toExecutedCategory(
    eligibleCount,
    deleted,
    remaining,
    params.sampleLimit,
  );
}

async function executeScansBatch(
  tx: Tx,
  params: PruneRetentionParams,
): Promise<CategoryResult> {
  const where = scansEligibilitySql(params);
  const countRows = await tx.$queryRaw<
    CountRow[]
  >`SELECT COUNT(*)::int AS count FROM scans s WHERE ${where}`;
  const eligibleCount = countRows[0]?.count ?? 0;
  if (eligibleCount === 0) return EMPTY_CATEGORY;

  const locked = await tx.$queryRaw<IdRow[]>`
    SELECT s.id FROM scans s
    WHERE ${where}
    ORDER BY s.finished_at ASC, s.id ASC
    LIMIT ${params.batchSize}
    FOR UPDATE OF s SKIP LOCKED
  `;
  const lockedIds = locked.map((row) => row.id);
  let deleted: DeletedRow[] = [];
  if (lockedIds.length > 0) {
    // Lock referencing findings in deterministic order so concurrent
    // updateFinding transactions serialize before re-checking eligibility
    // and deleting scans.
    await tx.$queryRaw<IdRow[]>`
      SELECT f.id FROM findings f
      WHERE f.scan_id = ANY(${lockedIds}::uuid[])
      ORDER BY f.id ASC
      FOR UPDATE
    `;
    deleted = await tx.$queryRaw<DeletedRow[]>`
      DELETE FROM scans s
      WHERE s.id = ANY(${lockedIds}::uuid[])
        AND ${where}
      RETURNING s.id, s.project_id
    `;
  }
  const remaining = await tx.$queryRaw<
    ExistsRow[]
  >`SELECT EXISTS (SELECT 1 FROM scans s WHERE ${where}) AS has_more`;
  return toExecutedCategory(
    eligibleCount,
    deleted,
    remaining,
    params.sampleLimit,
  );
}

export async function prunePrismaRetention(
  prisma: PrismaClient,
  params: PruneRetentionParams,
): Promise<PruneRetentionResult> {
  if (params.dryRun) {
    const [findings, scans] = await Promise.all([
      dryRunFindings(prisma, params),
      dryRunScans(prisma, params),
    ]);
    return { scans, findings };
  }
  return prisma.$transaction(async (tx) => {
    const findings = await executeFindingsBatch(tx, params);
    const scans = await executeScansBatch(tx, params);
    return { scans, findings };
  }, TRANSACTION_OPTIONS);
}
