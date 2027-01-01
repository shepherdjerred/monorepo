import {
  findingIdentifier,
  isScannerArchive,
  isOpenFindingStatus,
  type ActorSummary,
  type FindingDetail,
  type FindingSeverity,
  type FindingSummary,
  type LearningSummary,
  type PointConnectionSummary,
  type ProjectSummary,
  type ScanSummary,
  type SecurityPointDetail,
  type SecurityPointSummary,
  type SubmoduleSummary,
} from "#shared/contract.ts";
import { computeTileTone, highestSeverity } from "#domain/coverage.ts";
import type {
  ActorRecord,
  FindingRecord,
  LearningRecord,
  PointConnectionRecord,
  ProjectRecord,
  ScanRecord,
  SecurityPointRecord,
  SubmoduleRecord,
} from "#infrastructure/repository.ts";

export function toActorSummary(
  actor: ActorRecord | undefined,
): ActorSummary | null {
  if (actor === undefined) return null;
  return {
    id: actor.id,
    key: actor.key,
    kind: actor.kind,
    name: actor.name,
    metadata: actor.metadata,
    lastSeenAt: actor.lastSeenAt.toISOString(),
  };
}

export function indexOpenFindingSeveritiesByPoint(
  findings: readonly FindingRecord[],
): ReadonlyMap<string, FindingSeverity[]> {
  const map = new Map<string, FindingSeverity[]>();
  for (const finding of findings) {
    if (!isOpenFindingStatus(finding.status)) continue;
    for (const pointId of finding.pointIds) {
      const list = map.get(pointId);
      if (list === undefined) map.set(pointId, [finding.severity]);
      else list.push(finding.severity);
    }
  }
  return map;
}

function tallyCoverageCounts(
  points: readonly SecurityPointRecord[],
  findings: readonly FindingRecord[],
): {
  readonly pointCount: number;
  readonly verifiedPointCount: number;
  readonly stalePointCount: number;
  readonly unverifiedPointCount: number;
  readonly openFindingCount: number;
  readonly highCriticalFindingCount: number;
} {
  let verifiedPointCount = 0;
  let stalePointCount = 0;
  let unverifiedPointCount = 0;
  for (const point of points) {
    if (point.status === "verified") verifiedPointCount += 1;
    else if (point.status === "stale") stalePointCount += 1;
    else unverifiedPointCount += 1;
  }

  let openFindingCount = 0;
  let highCriticalFindingCount = 0;
  for (const finding of findings) {
    if (!isOpenFindingStatus(finding.status)) continue;
    openFindingCount += 1;
    if (finding.severity === "critical" || finding.severity === "high") {
      highCriticalFindingCount += 1;
    }
  }

  return {
    pointCount: points.length,
    verifiedPointCount,
    stalePointCount,
    unverifiedPointCount,
    openFindingCount,
    highCriticalFindingCount,
  };
}

export function buildProjectSummary(params: {
  readonly project: ProjectRecord;
  readonly submodules: readonly SubmoduleRecord[];
  readonly points: readonly SecurityPointRecord[];
  readonly findings: readonly FindingRecord[];
  readonly scans: readonly ScanRecord[];
  readonly learnings: readonly LearningRecord[];
}): ProjectSummary {
  let lastScanAt: Date | null = null;
  for (const scan of params.scans) {
    if (
      lastScanAt === null ||
      scan.startedAt.getTime() > lastScanAt.getTime()
    ) {
      lastScanAt = scan.startedAt;
    }
  }

  return {
    id: params.project.id,
    slug: params.project.slug,
    name: params.project.name,
    repoUrl: params.project.repoUrl,
    defaultBranch: params.project.defaultBranch,
    description: params.project.description,
    submoduleCount: params.submodules.length,
    ...tallyCoverageCounts(params.points, params.findings),
    scanCount: params.scans.length,
    learningCount: params.learnings.length,
    lastScanAt: lastScanAt === null ? null : lastScanAt.toISOString(),
    createdAt: params.project.createdAt.toISOString(),
    updatedAt: params.project.updatedAt.toISOString(),
  };
}

export function buildSubmoduleSummary(params: {
  readonly projectSlug: string;
  readonly submodule: SubmoduleRecord;
  readonly points: readonly SecurityPointRecord[];
  readonly findings: readonly FindingRecord[];
}): SubmoduleSummary {
  return {
    id: params.submodule.id,
    projectId: params.submodule.projectId,
    projectSlug: params.projectSlug,
    slug: params.submodule.slug,
    name: params.submodule.name,
    description: params.submodule.description,
    exposure: params.submodule.exposure,
    pathGlobs: [...params.submodule.pathGlobs],
    sortOrder: params.submodule.sortOrder,
    ...tallyCoverageCounts(params.points, params.findings),
    createdAt: params.submodule.createdAt.toISOString(),
    updatedAt: params.submodule.updatedAt.toISOString(),
  };
}

export function buildPointSummary(params: {
  readonly point: SecurityPointRecord;
  readonly projectSlug: string;
  readonly submodule: SubmoduleRecord | undefined;
  readonly actors: ReadonlyMap<string, ActorRecord>;
  readonly openSeverities: readonly FindingSeverity[];
}): SecurityPointSummary {
  const verifiedBy =
    params.point.verifiedByActorId === null
      ? null
      : toActorSummary(params.actors.get(params.point.verifiedByActorId));
  return {
    id: params.point.id,
    projectId: params.point.projectId,
    projectSlug: params.projectSlug,
    submoduleId: params.point.submoduleId,
    submoduleSlug: params.submodule?.slug ?? "unknown",
    submoduleName: params.submodule?.name ?? "Unknown",
    key: params.point.key,
    lane: params.point.lane,
    title: params.point.title,
    description: params.point.description,
    filePath: params.point.filePath,
    symbol: params.point.symbol,
    lineStart: params.point.lineStart,
    lineEnd: params.point.lineEnd,
    status: params.point.status,
    verifiedCommit: params.point.verifiedCommit,
    verifiedAt:
      params.point.verifiedAt === null
        ? null
        : params.point.verifiedAt.toISOString(),
    verifiedBy,
    notes: params.point.notes,
    metadata:
      params.point.metadata === null ? null : { ...params.point.metadata },
    openFindingCount: params.openSeverities.length,
    highestFindingSeverity: highestSeverity(params.openSeverities),
    tileTone: computeTileTone(params.point.status, params.openSeverities),
    createdAt: params.point.createdAt.toISOString(),
    updatedAt: params.point.updatedAt.toISOString(),
  };
}

export function buildConnectionSummary(params: {
  readonly connection: PointConnectionRecord;
  readonly fromPoint: SecurityPointRecord;
  readonly toPoint: SecurityPointRecord;
}): PointConnectionSummary {
  return {
    id: params.connection.id,
    projectId: params.connection.projectId,
    fromPointId: params.connection.fromPointId,
    fromPointKey: params.fromPoint.key,
    fromPointTitle: params.fromPoint.title,
    fromPointLane: params.fromPoint.lane,
    toPointId: params.connection.toPointId,
    toPointKey: params.toPoint.key,
    toPointTitle: params.toPoint.title,
    toPointLane: params.toPoint.lane,
    relation: params.connection.relation,
    note: params.connection.note,
    createdAt: params.connection.createdAt.toISOString(),
  };
}

export function buildFindingSummary(params: {
  readonly finding: FindingRecord;
  readonly projectSlug: string;
  readonly submodule: SubmoduleRecord | undefined;
  readonly actors: ReadonlyMap<string, ActorRecord>;
}): FindingSummary {
  const createdBy =
    params.finding.createdByActorId === null
      ? null
      : toActorSummary(params.actors.get(params.finding.createdByActorId));
  const updatedBy =
    params.finding.updatedByActorId === null
      ? null
      : toActorSummary(params.actors.get(params.finding.updatedByActorId));
  return {
    id: params.finding.id,
    archived: isScannerArchive(params.finding.fingerprint),
    evidenceKey: params.finding.evidenceKey,
    decisionStale:
      params.finding.decisions?.[0] !== undefined &&
      params.finding.decisions[0].evidenceKey !== params.finding.evidenceKey,
    decisions: params.finding.decisions ?? [],
    reassessmentRequested: params.finding.reassessmentRequested ?? false,
    number: params.finding.number,
    identifier: findingIdentifier(params.finding.number),
    projectId: params.finding.projectId,
    projectSlug: params.projectSlug,
    submoduleId: params.finding.submoduleId,
    submoduleSlug: params.submodule?.slug ?? null,
    submoduleName: params.submodule?.name ?? null,
    scanId: params.finding.scanId,
    fingerprint: params.finding.fingerprint,
    title: params.finding.title,
    severity: params.finding.severity,
    category: params.finding.category,
    cwe: params.finding.cwe,
    impact: params.finding.impact,
    reproductionStatus: params.finding.reproductionStatus,
    status: params.finding.status,
    commit: params.finding.commit,
    trackerIssueKey: params.finding.trackerIssueKey,
    pointIds: [...params.finding.pointIds],
    pointCount: params.finding.pointIds.length,
    createdBy,
    updatedBy,
    createdAt: params.finding.createdAt.toISOString(),
    updatedAt: params.finding.updatedAt.toISOString(),
  };
}

export function buildFindingDetail(params: {
  readonly finding: FindingRecord;
  readonly projectSlug: string;
  readonly submodule: SubmoduleRecord | undefined;
  readonly actors: ReadonlyMap<string, ActorRecord>;
  readonly points: readonly SecurityPointSummary[];
}): FindingDetail {
  return {
    ...buildFindingSummary(params),
    description: params.finding.description,
    reproduction: params.finding.reproduction,
    notes: params.finding.notes,
    points: [...params.points],
  };
}

export function buildPointDetail(params: {
  readonly summary: SecurityPointSummary;
  readonly outgoing: readonly PointConnectionSummary[];
  readonly incoming: readonly PointConnectionSummary[];
  readonly findings: readonly FindingSummary[];
}): SecurityPointDetail {
  return {
    ...params.summary,
    outgoing: [...params.outgoing],
    incoming: [...params.incoming],
    findings: [...params.findings],
  };
}

export function buildScanSummary(params: {
  readonly scan: ScanRecord;
  readonly projectSlug: string;
  readonly actors: ReadonlyMap<string, ActorRecord>;
  readonly findingCount: number;
}): ScanSummary {
  const actor =
    params.scan.actorId === null
      ? null
      : toActorSummary(params.actors.get(params.scan.actorId));
  return {
    id: params.scan.id,
    projectId: params.scan.projectId,
    projectSlug: params.projectSlug,
    kind: params.scan.kind,
    title: params.scan.title,
    commit: params.scan.commit,
    prNumber: params.scan.prNumber,
    scope: params.scan.scope,
    summary: params.scan.summary,
    stats: params.scan.stats === null ? null : { ...params.scan.stats },
    actor,
    findingCount: params.findingCount,
    startedAt: params.scan.startedAt.toISOString(),
    finishedAt:
      params.scan.finishedAt === null
        ? null
        : params.scan.finishedAt.toISOString(),
    createdAt: params.scan.createdAt.toISOString(),
  };
}

export function buildLearningSummary(params: {
  readonly learning: LearningRecord;
  readonly projectSlug: string;
  readonly submodule: SubmoduleRecord | undefined;
  readonly actors: ReadonlyMap<string, ActorRecord>;
}): LearningSummary {
  const actor =
    params.learning.actorId === null
      ? null
      : toActorSummary(params.actors.get(params.learning.actorId));
  return {
    id: params.learning.id,
    projectId: params.learning.projectId,
    projectSlug: params.projectSlug,
    submoduleId: params.learning.submoduleId,
    submoduleSlug: params.submodule?.slug ?? null,
    submoduleName: params.submodule?.name ?? null,
    title: params.learning.title,
    body: params.learning.body,
    tags: [...params.learning.tags],
    actor,
    createdAt: params.learning.createdAt.toISOString(),
    updatedAt: params.learning.updatedAt.toISOString(),
  };
}
