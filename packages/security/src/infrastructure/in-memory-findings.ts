import { isScannerArchive } from "#shared/contract.ts";
import { pruneInMemoryRetention } from "#infrastructure/in-memory-retention.ts";
import type { InMemorySecurityStore } from "#infrastructure/in-memory-state.ts";
import {
  NotFoundError,
  ConflictError,
  type FindingRecord,
  type LearningRecord,
  type ListFindingsFilter,
  type ListLearningsFilter,
  type ScanRecord,
  type UpdateFindingData,
  type UpsertFindingData,
} from "#infrastructure/repository.ts";
import {
  buildNewFindingBase,
  buildNewLearningFields,
  compareFindings,
  type FindingsAndRecordsMethods,
} from "#infrastructure/repository-helpers.ts";

function matchesInventory(
  finding: FindingRecord,
  filter: ListFindingsFilter,
): boolean {
  if (filter.includeArchived !== true && isScannerArchive(finding.fingerprint))
    return false;
  if (filter.projectId !== undefined && finding.projectId !== filter.projectId)
    return false;
  if (
    filter.reassessmentRequested !== undefined &&
    (finding.reassessmentRequested ?? false) !== filter.reassessmentRequested
  )
    return false;
  return true;
}

function matchesFindingFilter(
  finding: FindingRecord,
  filter: ListFindingsFilter,
): boolean {
  if (!matchesInventory(finding, filter)) return false;
  if (
    filter.submoduleId !== undefined &&
    finding.submoduleId !== filter.submoduleId
  )
    return false;
  if (
    filter.statuses !== undefined &&
    !filter.statuses.includes(finding.status)
  )
    return false;
  if (
    filter.severities !== undefined &&
    !filter.severities.includes(finding.severity)
  )
    return false;
  if (
    filter.category !== undefined &&
    finding.category.toLowerCase() !== filter.category.toLowerCase()
  )
    return false;
  const search = filter.search?.trim().toLowerCase();
  if (search !== undefined && search !== "") {
    const haystack = [
      finding.title,
      finding.category,
      finding.description,
      finding.cwe ?? "",
    ]
      .join("\n")
      .toLowerCase();
    if (!haystack.includes(search)) return false;
  }
  return true;
}

function decisionFields(data: UpdateFindingData) {
  return {
    ...(data.decisions === undefined ? {} : { decisions: data.decisions }),
    ...(data.reassessmentRequested === undefined
      ? {}
      : { reassessmentRequested: data.reassessmentRequested }),
  };
}

function applyFindingPatch(
  existing: FindingRecord,
  data: UpdateFindingData,
): FindingRecord {
  return {
    ...existing,
    submoduleId:
      data.submoduleId === undefined ? existing.submoduleId : data.submoduleId,
    title: data.title ?? existing.title,
    severity: data.severity ?? existing.severity,
    category: data.category ?? existing.category,
    cwe: data.cwe === undefined ? existing.cwe : data.cwe,
    impact: data.impact ?? existing.impact,
    description: data.description ?? existing.description,
    reproduction: data.reproduction ?? existing.reproduction,
    reproductionStatus: data.reproductionStatus ?? existing.reproductionStatus,
    status: data.status ?? existing.status,
    commit: data.commit === undefined ? existing.commit : data.commit,
    trackerIssueKey:
      data.trackerIssueKey === undefined
        ? existing.trackerIssueKey
        : data.trackerIssueKey,
    notes: data.notes ?? existing.notes,
    pointIds:
      data.pointIds === undefined
        ? existing.pointIds
        : [...new Set(data.pointIds)],
    updatedByActorId: data.actorId,
    updatedAt: data.now,
  };
}

function matchesLearningFilter(
  learning: LearningRecord,
  filter: ListLearningsFilter,
): boolean {
  if (learning.projectId !== filter.projectId) return false;
  if (
    filter.submoduleId !== undefined &&
    learning.submoduleId !== filter.submoduleId
  )
    return false;
  if (filter.tag !== undefined && !learning.tags.includes(filter.tag))
    return false;
  const search = filter.search?.trim().toLowerCase();
  if (search !== undefined && search !== "") {
    const haystack = `${learning.title}\n${learning.body}`.toLowerCase();
    if (!haystack.includes(search)) return false;
  }
  return true;
}

export function createInMemoryFindingsAndRecords(
  store: InMemorySecurityStore,
): FindingsAndRecordsMethods {
  const findByFingerprint = (
    projectId: string,
    fingerprint: string,
  ): FindingRecord | null => {
    for (const finding of store.findings.values()) {
      if (
        finding.projectId === projectId &&
        finding.fingerprint === fingerprint
      )
        return finding;
    }
    return null;
  };

  return {
    listFindings: (filter) => {
      const results = [...store.findings.values()].filter((finding) =>
        matchesFindingFilter(finding, filter),
      );
      results.sort(compareFindings);
      const start = filter.offset ?? 0;
      return Promise.resolve(
        filter.limit === undefined
          ? results.slice(start)
          : results.slice(start, start + filter.limit),
      );
    },

    countFindingsByScanIds: (scanIds) => {
      const allowed = new Set(scanIds);
      const counts = new Map<string, number>();
      if (allowed.size === 0) return Promise.resolve(counts);
      for (const finding of store.findings.values()) {
        if (finding.scanId !== null && allowed.has(finding.scanId)) {
          counts.set(finding.scanId, (counts.get(finding.scanId) ?? 0) + 1);
        }
      }
      return Promise.resolve(counts);
    },

    findFindingById: (id) => Promise.resolve(store.findings.get(id) ?? null),

    findFindingByNumber: (number) => {
      for (const finding of store.findings.values()) {
        if (finding.number === number) return Promise.resolve(finding);
      }
      return Promise.resolve(null);
    },

    upsertFinding: (data: UpsertFindingData) => {
      const existing =
        data.fingerprint !== undefined && data.fingerprint !== null
          ? findByFingerprint(data.projectId, data.fingerprint)
          : null;
      if (existing !== null) {
        const updated: FindingRecord = {
          ...applyFindingPatch(existing, data),
          ...(data.evidenceKey === undefined
            ? {}
            : { evidenceKey: data.evidenceKey }),
          ...(data.evidenceKey !== undefined &&
          data.evidenceKey !== existing.evidenceKey &&
          existing.status === "false_positive"
            ? { status: "open" }
            : {}),
          reassessmentRequested: false,
          scanId: data.scanId === undefined ? existing.scanId : data.scanId,
        };
        store.findings.set(updated.id, updated);
        return Promise.resolve(updated);
      }
      const created: FindingRecord = {
        ...buildNewFindingBase(data),
        number: store.nextFindingNumber,
        pointIds:
          data.pointIds === undefined ? [] : [...new Set(data.pointIds)],
      };
      store.nextFindingNumber += 1;
      store.findings.set(created.id, created);
      return Promise.resolve(created);
    },

    updateFinding: (id, data) => {
      const existing = store.findings.get(id);
      if (existing === undefined)
        return Promise.reject(new NotFoundError(`Finding ${id} not found`));
      if (
        data.expectedUpdatedAt !== undefined &&
        existing.updatedAt.getTime() !== data.expectedUpdatedAt.getTime()
      )
        return Promise.reject(
          new ConflictError("Finding changed. Refresh before deciding."),
        );
      const updated = {
        ...applyFindingPatch(existing, data),
        ...decisionFields(data),
      };
      store.findings.set(id, updated);
      return Promise.resolve(updated);
    },

    deleteFinding: (id) => {
      if (!store.findings.delete(id))
        return Promise.reject(new NotFoundError(`Finding ${id} not found`));
      return Promise.resolve();
    },

    listScans: (projectId, limit, offset): Promise<ScanRecord[]> => {
      const results = [...store.scans.values()]
        .filter((scan) => scan.projectId === projectId)
        .sort(
          (left, right) =>
            right.startedAt.getTime() - left.startedAt.getTime() ||
            right.createdAt.getTime() - left.createdAt.getTime(),
        );
      const start = offset ?? 0;
      return Promise.resolve(
        limit === undefined
          ? results.slice(start)
          : results.slice(start, start + limit),
      );
    },

    findScanById: (id) => Promise.resolve(store.scans.get(id) ?? null),

    createScan: (data) => {
      const created: ScanRecord = {
        id: data.id,
        projectId: data.projectId,
        kind: data.kind,
        title: data.title,
        commit: data.commit,
        prNumber: data.prNumber,
        scope: data.scope,
        summary: data.summary,
        stats: data.stats,
        actorId: data.actorId,
        startedAt: data.startedAt,
        finishedAt: data.finishedAt,
        createdAt: data.now,
      };
      store.scans.set(created.id, created);
      return Promise.resolve(created);
    },

    deleteScan: (id) => {
      if (!store.scans.delete(id))
        return Promise.reject(new NotFoundError(`Scan ${id} not found`));
      for (const [findingId, finding] of store.findings) {
        if (finding.scanId === id) {
          store.findings.set(findingId, { ...finding, scanId: null });
        }
      }
      return Promise.resolve();
    },

    listLearnings: (filter) => {
      const results = [...store.learnings.values()]
        .filter((learning) => matchesLearningFilter(learning, filter))
        .sort(
          (left, right) =>
            right.updatedAt.getTime() - left.updatedAt.getTime() ||
            right.createdAt.getTime() - left.createdAt.getTime(),
        );
      const start = filter.offset ?? 0;
      return Promise.resolve(
        filter.limit === undefined
          ? results.slice(start)
          : results.slice(start, start + filter.limit),
      );
    },

    findLearningById: (id) => Promise.resolve(store.learnings.get(id) ?? null),

    upsertLearning: (data) => {
      if (data.isUpdate) {
        const existing = store.learnings.get(data.id);
        if (existing === undefined)
          return Promise.reject(
            new NotFoundError(`Learning ${data.id} not found`),
          );
        const updated: LearningRecord = {
          ...existing,
          submoduleId:
            data.submoduleId === undefined
              ? existing.submoduleId
              : data.submoduleId,
          title: data.title,
          body: data.body,
          tags: data.tags === undefined ? existing.tags : [...data.tags],
          actorId: data.actorId,
          updatedAt: data.now,
        };
        store.learnings.set(data.id, updated);
        return Promise.resolve(updated);
      }
      const created: LearningRecord = buildNewLearningFields(data);
      store.learnings.set(created.id, created);
      return Promise.resolve(created);
    },

    deleteLearning: (id) => {
      if (!store.learnings.delete(id))
        return Promise.reject(new NotFoundError(`Learning ${id} not found`));
      return Promise.resolve();
    },

    pruneRetention: (params) =>
      Promise.resolve(pruneInMemoryRetention(store, params)),
  };
}
