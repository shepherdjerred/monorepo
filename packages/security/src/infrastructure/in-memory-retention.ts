import { isScannerArchive } from "#shared/contract.ts";
import type { InMemorySecurityStore } from "#infrastructure/in-memory-state.ts";
import type {
  FindingRecord,
  PruneRetentionParams,
  PruneRetentionResult,
  ScanRecord,
} from "#infrastructure/repository.ts";

type CategoryResult = PruneRetentionResult["scans"];

function isProtectedFinding(finding: FindingRecord): boolean {
  if (
    isScannerArchive(finding.fingerprint) ||
    (finding.decisions?.length ?? 0) > 0
  )
    return true;
  if (
    finding.status === "open" ||
    finding.status === "in_progress" ||
    finding.status === "accepted_risk"
  ) {
    return true;
  }
  return (
    finding.trackerIssueKey !== null && finding.trackerIssueKey.trim() !== ""
  );
}

function compareScansDesc(left: ScanRecord, right: ScanRecord): number {
  return (
    right.startedAt.getTime() - left.startedAt.getTime() ||
    right.createdAt.getTime() - left.createdAt.getTime() ||
    right.id.localeCompare(left.id)
  );
}

function latestScanIdsByProjectAndKind(
  scans: Iterable<ScanRecord>,
): Set<string> {
  const latestByGroup = new Map<string, ScanRecord>();
  for (const scan of scans) {
    const groupKey = `${scan.projectId}\0${scan.kind}`;
    const current = latestByGroup.get(groupKey);
    if (current === undefined || compareScansDesc(scan, current) < 0) {
      latestByGroup.set(groupKey, scan);
    }
  }
  return new Set([...latestByGroup.values()].map((scan) => scan.id));
}

function protectedScanIdsFromFindings(
  findings: Iterable<FindingRecord>,
): Set<string> {
  const protectedIds = new Set<string>();
  for (const finding of findings) {
    if (finding.scanId !== null && isProtectedFinding(finding)) {
      protectedIds.add(finding.scanId);
    }
  }
  return protectedIds;
}

function finalizeBatch<
  T extends { readonly id: string; readonly projectId: string },
>(
  eligible: readonly T[],
  params: PruneRetentionParams,
  applyDelete: (batch: readonly T[]) => void,
): CategoryResult {
  const batch = eligible.slice(0, params.batchSize);
  const hasMore = eligible.length > params.batchSize;
  const sampleIds = batch.slice(0, params.sampleLimit).map((row) => row.id);
  if (params.dryRun) {
    return {
      eligibleCount: eligible.length,
      deletedCount: 0,
      hasMore,
      sampleIds,
      affectedProjectIds: [],
    };
  }
  applyDelete(batch);
  return {
    eligibleCount: eligible.length,
    deletedCount: batch.length,
    hasMore,
    sampleIds,
    affectedProjectIds: [...new Set(batch.map((row) => row.projectId))],
  };
}

function pruneFindings(
  store: InMemorySecurityStore,
  params: PruneRetentionParams,
  excluded: ReadonlySet<string>,
): CategoryResult {
  const cutoffMs = params.cutoff.getTime();
  const eligible = [...store.findings.values()]
    .filter(
      (finding) =>
        finding.updatedAt.getTime() < cutoffMs &&
        !isProtectedFinding(finding) &&
        (params.projectId === undefined ||
          finding.projectId === params.projectId) &&
        !excluded.has(finding.id),
    )
    .sort(
      (left, right) =>
        left.updatedAt.getTime() - right.updatedAt.getTime() ||
        left.id.localeCompare(right.id),
    );

  return finalizeBatch(eligible, params, (batch) => {
    for (const finding of batch) {
      store.findings.delete(finding.id);
    }
  });
}

function pruneScans(
  store: InMemorySecurityStore,
  params: PruneRetentionParams,
  excluded: ReadonlySet<string>,
): CategoryResult {
  const cutoffMs = params.cutoff.getTime();
  const latestScanIds = latestScanIdsByProjectAndKind(store.scans.values());
  const scansWithProtectedFindings = protectedScanIdsFromFindings(
    store.findings.values(),
  );

  const eligible = [...store.scans.values()]
    .filter(
      (scan) =>
        scan.finishedAt !== null &&
        scan.finishedAt.getTime() < cutoffMs &&
        !latestScanIds.has(scan.id) &&
        !scansWithProtectedFindings.has(scan.id) &&
        (params.projectId === undefined ||
          scan.projectId === params.projectId) &&
        !excluded.has(scan.id),
    )
    .sort(
      (left, right) =>
        (left.finishedAt?.getTime() ?? 0) -
          (right.finishedAt?.getTime() ?? 0) || left.id.localeCompare(right.id),
    );

  return finalizeBatch(eligible, params, (batch) => {
    const deletedScanIds = new Set(batch.map((row) => row.id));
    for (const scan of batch) {
      store.scans.delete(scan.id);
    }
    for (const [findingId, finding] of store.findings) {
      if (finding.scanId !== null && deletedScanIds.has(finding.scanId)) {
        store.findings.set(findingId, { ...finding, scanId: null });
      }
    }
  });
}

export function pruneInMemoryRetention(
  store: InMemorySecurityStore,
  params: PruneRetentionParams,
): PruneRetentionResult {
  const excluded = new Set(params.excludeIds);
  const findings = pruneFindings(store, params, excluded);
  const scans = pruneScans(store, params, excluded);
  return { scans, findings };
}
