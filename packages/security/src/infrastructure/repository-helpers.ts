import { SEVERITY_RANK } from "#domain/coverage.ts";
import type {
  FindingRecord,
  LearningRecord,
  SecurityPointRecord,
  SecurityRepository,
  SubmoduleRecord,
  UpsertFindingData,
  UpsertLearningData,
  UpsertPointData,
  UpsertSubmoduleData,
} from "#infrastructure/repository.ts";

export type FindingsAndRecordsMethods = Pick<
  SecurityRepository,
  | "listFindings"
  | "countFindingsByScanIds"
  | "findFindingById"
  | "findFindingByNumber"
  | "upsertFinding"
  | "updateFinding"
  | "deleteFinding"
  | "listScans"
  | "findScanById"
  | "createScan"
  | "deleteScan"
  | "listLearnings"
  | "findLearningById"
  | "upsertLearning"
  | "deleteLearning"
  | "pruneRetention"
>;

export function compareFindings(
  left: FindingRecord,
  right: FindingRecord,
): number {
  return (
    SEVERITY_RANK[right.severity] - SEVERITY_RANK[left.severity] ||
    right.updatedAt.getTime() - left.updatedAt.getTime() ||
    right.number - left.number
  );
}

export function appendStaleReason(
  existing: string,
  reason: string | undefined,
): string {
  const trimmed = reason?.trim();
  if (trimmed === undefined || trimmed === "") return existing;
  const line = `[stale] ${trimmed}`;
  return existing.trim() === "" ? line : `${existing}\n${line}`;
}

export function buildNewSubmoduleFields(
  data: UpsertSubmoduleData,
): Omit<SubmoduleRecord, "pathGlobs"> & { pathGlobs: string[] } {
  return {
    id: data.id,
    projectId: data.projectId,
    slug: data.slug,
    name: data.name,
    description: data.description ?? "",
    exposure: data.exposure ?? "unknown",
    pathGlobs: data.pathGlobs === undefined ? [] : [...data.pathGlobs],
    sortOrder: data.sortOrder ?? 0,
    createdAt: data.now,
    updatedAt: data.now,
  };
}

export function buildNewPointBase(
  item: UpsertPointData,
): Omit<SecurityPointRecord, "metadata"> {
  return {
    id: item.id,
    projectId: item.projectId,
    submoduleId: item.submoduleId,
    key: item.key,
    lane: item.lane,
    title: item.title,
    description: item.description ?? "",
    filePath: item.filePath,
    symbol: item.symbol ?? null,
    lineStart: item.lineStart ?? null,
    lineEnd: item.lineEnd ?? null,
    status: item.status ?? "unverified",
    verifiedCommit: item.verifiedCommit ?? null,
    verifiedAt: item.verifiedAt ?? null,
    verifiedByActorId: item.verifiedByActorId ?? null,
    notes: item.notes ?? "",
    createdAt: item.now,
    updatedAt: item.now,
  };
}

export function buildNewFindingBase(
  data: UpsertFindingData,
): Omit<FindingRecord, "number" | "pointIds"> {
  return {
    ...(data.evidenceKey === undefined
      ? {}
      : { evidenceKey: data.evidenceKey }),
    id: data.id,
    projectId: data.projectId,
    submoduleId: data.submoduleId ?? null,
    scanId: data.scanId ?? null,
    fingerprint: data.fingerprint ?? null,
    title: data.title,
    severity: data.severity,
    category: data.category,
    cwe: data.cwe ?? null,
    impact: data.impact ?? "",
    description: data.description ?? "",
    reproduction: data.reproduction ?? "",
    reproductionStatus: data.reproductionStatus ?? "none",
    status: data.status ?? "open",
    commit: data.commit ?? null,
    trackerIssueKey: data.trackerIssueKey ?? null,
    notes: data.notes ?? "",
    createdByActorId: data.actorId,
    updatedByActorId: data.actorId,
    createdAt: data.now,
    updatedAt: data.now,
  };
}

export function buildNewLearningFields(
  data: UpsertLearningData,
): Omit<LearningRecord, "tags"> & { tags: string[] } {
  return {
    id: data.id,
    projectId: data.projectId,
    submoduleId: data.submoduleId ?? null,
    title: data.title,
    body: data.body,
    tags: data.tags === undefined ? [] : [...data.tags],
    actorId: data.actorId,
    createdAt: data.now,
    updatedAt: data.now,
  };
}
