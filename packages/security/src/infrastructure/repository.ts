import type {
  ActorInput,
  ActorKind,
  ActorMetadata,
  ExposureLevel,
  FindingDecision,
  FindingSeverity,
  FindingStatus,
  PointStatus,
  ReproductionStatus,
  SecurityLane,
} from "#shared/contract.ts";

export class NotFoundError extends Error {
  override readonly name = "NotFoundError";
}

export class ConflictError extends Error {
  override readonly name = "ConflictError";
}

export class ValidationError extends Error {
  override readonly name = "ValidationError";
}

export type JsonObject = Readonly<Record<string, unknown>>;

export type ActorRecord = {
  readonly id: string;
  readonly key: string;
  readonly kind: ActorKind;
  readonly name: string;
  readonly metadata: ActorMetadata | null;
  readonly lastSeenAt: Date;
};

export type ProjectRecord = {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly repoUrl: string | null;
  readonly defaultBranch: string;
  readonly description: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type SubmoduleRecord = {
  readonly id: string;
  readonly projectId: string;
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  readonly exposure: ExposureLevel;
  readonly pathGlobs: readonly string[];
  readonly sortOrder: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type SecurityPointRecord = {
  readonly id: string;
  readonly projectId: string;
  readonly submoduleId: string;
  readonly key: string;
  readonly lane: SecurityLane;
  readonly title: string;
  readonly description: string;
  readonly filePath: string;
  readonly symbol: string | null;
  readonly lineStart: number | null;
  readonly lineEnd: number | null;
  readonly status: PointStatus;
  readonly verifiedCommit: string | null;
  readonly verifiedAt: Date | null;
  readonly verifiedByActorId: string | null;
  readonly notes: string;
  readonly metadata: JsonObject | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type PointConnectionRecord = {
  readonly id: string;
  readonly projectId: string;
  readonly fromPointId: string;
  readonly toPointId: string;
  readonly relation: string;
  readonly note: string;
  readonly createdAt: Date;
};

export type FindingRecord = {
  readonly evidenceKey?: string;
  readonly decisions?: FindingDecision[];
  readonly reassessmentRequested?: boolean;
  readonly id: string;
  readonly number: number;
  readonly projectId: string;
  readonly submoduleId: string | null;
  readonly scanId: string | null;
  readonly fingerprint: string | null;
  readonly title: string;
  readonly severity: FindingSeverity;
  readonly category: string;
  readonly cwe: string | null;
  readonly impact: string;
  readonly description: string;
  readonly reproduction: string;
  readonly reproductionStatus: ReproductionStatus;
  readonly status: FindingStatus;
  readonly commit: string | null;
  readonly trackerIssueKey: string | null;
  readonly notes: string;
  readonly pointIds: readonly string[];
  readonly createdByActorId: string | null;
  readonly updatedByActorId: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type ScanRecord = {
  readonly id: string;
  readonly projectId: string;
  readonly kind: string;
  readonly title: string;
  readonly commit: string | null;
  readonly prNumber: number | null;
  readonly scope: string;
  readonly summary: string;
  readonly stats: JsonObject | null;
  readonly actorId: string | null;
  readonly startedAt: Date;
  readonly finishedAt: Date | null;
  readonly createdAt: Date;
};

export type LearningRecord = {
  readonly id: string;
  readonly projectId: string;
  readonly submoduleId: string | null;
  readonly title: string;
  readonly body: string;
  readonly tags: readonly string[];
  readonly actorId: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type UpsertProjectData = {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly repoUrl?: string | null;
  readonly defaultBranch?: string;
  readonly description?: string;
  readonly now: Date;
};

export type UpsertSubmoduleData = {
  readonly id: string;
  readonly projectId: string;
  readonly slug: string;
  readonly name: string;
  readonly description?: string;
  readonly exposure?: ExposureLevel;
  readonly pathGlobs?: readonly string[];
  readonly sortOrder?: number;
  readonly now: Date;
};

export type ListPointsFilter = {
  readonly projectId: string;
  readonly submoduleId?: string;
  readonly lane?: SecurityLane;
  readonly status?: PointStatus;
  readonly search?: string;
  readonly limit?: number;
};

export type UpsertPointData = {
  readonly id: string;
  readonly projectId: string;
  readonly submoduleId: string;
  readonly key: string;
  readonly lane: SecurityLane;
  readonly title: string;
  readonly description?: string;
  readonly filePath: string;
  readonly symbol?: string | null;
  readonly lineStart?: number | null;
  readonly lineEnd?: number | null;
  readonly status?: PointStatus;
  readonly verifiedCommit?: string | null;
  readonly verifiedAt?: Date | null;
  readonly verifiedByActorId?: string | null;
  readonly notes?: string;
  readonly metadata?: JsonObject | null;
  readonly now: Date;
};

export type UpsertConnectionData = {
  readonly id: string;
  readonly projectId: string;
  readonly fromPointId: string;
  readonly toPointId: string;
  readonly relation: string;
  readonly note: string;
  readonly now: Date;
};

export type ListFindingsFilter = {
  readonly includeArchived?: boolean;
  readonly reassessmentRequested?: boolean | undefined;
  readonly projectId?: string;
  readonly submoduleId?: string;
  readonly statuses?: readonly FindingStatus[];
  readonly severities?: readonly FindingSeverity[];
  readonly category?: string;
  readonly search?: string;
  readonly limit?: number;
  readonly offset?: number;
};

type FindingMutableFields = {
  readonly submoduleId?: string | null;
  readonly cwe?: string | null;
  readonly impact?: string;
  readonly description?: string;
  readonly reproduction?: string;
  readonly reproductionStatus?: ReproductionStatus;
  readonly status?: FindingStatus;
  readonly commit?: string | null;
  readonly trackerIssueKey?: string | null;
  readonly notes?: string;
  readonly pointIds?: readonly string[];
  readonly actorId: string;
  readonly now: Date;
};

export type UpsertFindingData = FindingMutableFields & {
  readonly evidenceKey?: string;
  readonly id: string;
  readonly projectId: string;
  readonly scanId?: string | null;
  readonly fingerprint?: string | null;
  readonly title: string;
  readonly severity: FindingSeverity;
  readonly category: string;
};

export type UpdateFindingData = FindingMutableFields & {
  readonly decisions?: FindingDecision[];
  readonly reassessmentRequested?: boolean;
  readonly expectedUpdatedAt?: Date;
  readonly title?: string;
  readonly severity?: FindingSeverity;
  readonly category?: string;
};

export type CreateScanData = Omit<ScanRecord, "createdAt"> & {
  readonly now: Date;
};

export type ListLearningsFilter = {
  readonly projectId: string;
  readonly submoduleId?: string;
  readonly tag?: string;
  readonly search?: string;
  readonly limit?: number;
  readonly offset?: number;
};

export type UpsertLearningData = {
  readonly id: string;
  readonly isUpdate: boolean;
  readonly projectId: string;
  readonly submoduleId?: string | null;
  readonly title: string;
  readonly body: string;
  readonly tags?: readonly string[];
  readonly actorId: string;
  readonly now: Date;
};

export type PruneRetentionParams = {
  readonly projectId?: string;
  readonly cutoff: Date;
  readonly batchSize: number;
  readonly sampleLimit: number;
  readonly dryRun: boolean;
  readonly excludeIds: readonly string[];
};

export type PruneRetentionResult = {
  readonly scans: {
    readonly eligibleCount: number;
    readonly deletedCount: number;
    readonly hasMore: boolean;
    readonly sampleIds: readonly string[];
    readonly affectedProjectIds: readonly string[];
  };
  readonly findings: PruneRetentionResult["scans"];
};

export type SecurityRepository = {
  readonly ping: () => Promise<boolean>;
  readonly close: () => Promise<void>;

  readonly upsertActor: (input: ActorInput, now: Date) => Promise<ActorRecord>;
  readonly actorsById: (
    ids: readonly string[],
  ) => Promise<Map<string, ActorRecord>>;

  readonly listProjects: () => Promise<ProjectRecord[]>;
  readonly findProjectBySlug: (slug: string) => Promise<ProjectRecord | null>;
  readonly findProjectById: (id: string) => Promise<ProjectRecord | null>;
  readonly upsertProject: (data: UpsertProjectData) => Promise<ProjectRecord>;
  readonly deleteProject: (id: string) => Promise<void>;

  readonly listSubmodules: (projectId: string) => Promise<SubmoduleRecord[]>;
  readonly findSubmoduleBySlug: (
    projectId: string,
    slug: string,
  ) => Promise<SubmoduleRecord | null>;
  readonly findSubmoduleById: (id: string) => Promise<SubmoduleRecord | null>;
  readonly upsertSubmodule: (
    data: UpsertSubmoduleData,
  ) => Promise<SubmoduleRecord>;
  readonly deleteSubmodule: (id: string) => Promise<void>;

  readonly listPoints: (
    filter: ListPointsFilter,
  ) => Promise<SecurityPointRecord[]>;
  readonly findPointById: (id: string) => Promise<SecurityPointRecord | null>;
  readonly findPointsByIds: (
    ids: readonly string[],
  ) => Promise<SecurityPointRecord[]>;
  readonly upsertPoints: (
    items: readonly UpsertPointData[],
  ) => Promise<SecurityPointRecord[]>;
  readonly markPointsStale: (
    pointIds: readonly string[],
    now: Date,
    reason?: string,
  ) => Promise<string[]>;
  readonly deletePoint: (id: string) => Promise<void>;

  readonly listConnectionsForPoint: (
    pointId: string,
  ) => Promise<PointConnectionRecord[]>;
  readonly findConnectionById: (
    id: string,
  ) => Promise<PointConnectionRecord | null>;
  readonly upsertConnection: (
    data: UpsertConnectionData,
  ) => Promise<PointConnectionRecord>;
  readonly deleteConnection: (id: string) => Promise<void>;

  readonly listFindings: (
    filter: ListFindingsFilter,
  ) => Promise<FindingRecord[]>;
  readonly countFindingsByScanIds: (
    scanIds: readonly string[],
  ) => Promise<Map<string, number>>;
  readonly findFindingById: (id: string) => Promise<FindingRecord | null>;
  readonly findFindingByNumber: (
    number: number,
  ) => Promise<FindingRecord | null>;
  readonly upsertFinding: (data: UpsertFindingData) => Promise<FindingRecord>;
  readonly updateFinding: (
    id: string,
    data: UpdateFindingData,
  ) => Promise<FindingRecord>;
  readonly deleteFinding: (id: string) => Promise<void>;

  readonly listScans: (
    projectId: string,
    limit?: number,
    offset?: number,
  ) => Promise<ScanRecord[]>;
  readonly findScanById: (id: string) => Promise<ScanRecord | null>;
  readonly createScan: (data: CreateScanData) => Promise<ScanRecord>;
  readonly deleteScan: (id: string) => Promise<void>;

  readonly listLearnings: (
    filter: ListLearningsFilter,
  ) => Promise<LearningRecord[]>;
  readonly findLearningById: (id: string) => Promise<LearningRecord | null>;
  readonly upsertLearning: (
    data: UpsertLearningData,
  ) => Promise<LearningRecord>;
  readonly deleteLearning: (id: string) => Promise<void>;

  readonly pruneRetention: (
    params: PruneRetentionParams,
  ) => Promise<PruneRetentionResult>;
};
