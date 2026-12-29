/**
 * Security wire contract: the single source of truth for the Hub security
 * module's server, its browser pages, and `toolkit security`.
 *
 * Everything that crosses a process boundary is parsed with these schemas on
 * both sides. Unknown enum values fail loudly; producers are fixed instead.
 */
import { z } from "zod";
import { AgentMetadataSchema } from "@shepherdjerred/agent-identity/schema";

/** Hub module id: UI under `/security`, API under `/api/security`. */
export const SECURITY_MODULE_ID = "security";
export const SECURITY_API_PREFIX = "/api/security";
export const SECURITY_STREAM_EVENT = "security";

/** Human-facing finding identifier prefix: `SEC-12`. */
export const FINDING_IDENTIFIER_PREFIX = "SEC-";
export const FINDING_IDENTIFIER_PATTERN = /^SEC-[1-9]\d*$/u;

export function findingIdentifier(number: number): string {
  return `${FINDING_IDENTIFIER_PREFIX}${String(number)}`;
}

/** `SEC-12`, `sec-12`, or `12` → 12. Anything else → null. */
export function parseFindingNumber(value: string): number | null {
  const match = /^(?:sec-)?([1-9]\d*)$/iu.exec(value.trim());
  return match?.[1] === undefined ? null : Number(match[1]);
}

/**
 * Normalize a repository-relative file path to forward slashes without leading
 * `./` or `/` prefixes or repeated separators.
 */
export function normalizeFilePath(filePath: string): string {
  return filePath
    .trim()
    .replaceAll("\\", "/")
    .replaceAll(/\/+/gu, "/")
    .replace(/^(?:\.\/|\/)+/u, "");
}

// ---------------------------------------------------------------------------
// Enums & Constants
// ---------------------------------------------------------------------------

export const SECURITY_LANES = [
  "entry_point",
  "trust_boundary",
  "access_control",
  "sink",
  "security_config",
] as const;
export const SecurityLaneSchema = z.enum(SECURITY_LANES);
export type SecurityLane = z.infer<typeof SecurityLaneSchema>;

export const SECURITY_LANE_LABELS: Readonly<Record<SecurityLane, string>> = {
  entry_point: "Entry points",
  trust_boundary: "Trust boundaries",
  access_control: "Access control",
  sink: "Sinks",
  security_config: "Security config",
};

export const POINT_STATUSES = ["unverified", "verified", "stale"] as const;
export const PointStatusSchema = z.enum(POINT_STATUSES);
export type PointStatus = z.infer<typeof PointStatusSchema>;

export const EXPOSURE_LEVELS = [
  "unknown",
  "public",
  "tailnet",
  "internal",
  "local",
] as const;
export const ExposureLevelSchema = z.enum(EXPOSURE_LEVELS);
export type ExposureLevel = z.infer<typeof ExposureLevelSchema>;

export const FINDING_SEVERITIES = [
  "critical",
  "high",
  "medium",
  "low",
  "info",
] as const;
export const FindingSeveritySchema = z.enum(FINDING_SEVERITIES);
export type FindingSeverity = z.infer<typeof FindingSeveritySchema>;

export const FINDING_STATUSES = [
  "open",
  "in_progress",
  "fixed",
  "accepted_risk",
  "false_positive",
] as const;
export const FindingStatusSchema = z.enum(FINDING_STATUSES);
export type FindingStatus = z.infer<typeof FindingStatusSchema>;

export const OPEN_FINDING_STATUSES: ReadonlySet<FindingStatus> =
  new Set<FindingStatus>(["open", "in_progress"]);

export function isOpenFindingStatus(status: FindingStatus): boolean {
  return OPEN_FINDING_STATUSES.has(status);
}

export const REPRODUCTION_STATUSES = ["none", "partial", "ready"] as const;
export const ReproductionStatusSchema = z.enum(REPRODUCTION_STATUSES);
export type ReproductionStatus = z.infer<typeof ReproductionStatusSchema>;

export const TILE_TONES = [
  "verified",
  "unverified",
  "stale",
  "medium",
  "high_critical",
] as const;
export const TileToneSchema = z.enum(TILE_TONES);
export type TileTone = z.infer<typeof TileToneSchema>;

export const RESERVED_PROJECT_SLUGS: ReadonlySet<string> = new Set([
  "findings",
  "new",
  "settings",
  "scans",
  "learnings",
]);

const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

export const ProjectSlugSchema = z
  .string()
  .min(1)
  .max(100)
  .regex(SLUG_REGEX, "Slug must be lowercase kebab-case")
  .refine(
    (value) => !RESERVED_PROJECT_SLUGS.has(value),
    "Project slug is reserved",
  );

export const SubmoduleSlugSchema = z
  .string()
  .min(1)
  .max(100)
  .regex(SLUG_REGEX, "Slug must be lowercase kebab-case");

const NonNegativeIntSchema = z.number().int().nonnegative();

export const JsonRecordSchema = z.record(z.string(), z.unknown());

// ---------------------------------------------------------------------------
// Actor attribution schemas
// ---------------------------------------------------------------------------

export const ACTOR_KINDS = ["human", "agent", "runner", "system"] as const;
export const ActorKindSchema = z.enum(ACTOR_KINDS);
export type ActorKind = z.infer<typeof ActorKindSchema>;

const ACTOR_KEY_PATTERN = /^[a-z0-9][a-z0-9._-]*:\S+$/u;

export const ActorMetadataSchema = AgentMetadataSchema.extend({});
export type ActorMetadata = z.infer<typeof ActorMetadataSchema>;

export const ActorSummarySchema = z.object({
  id: z.string(),
  key: z.string(),
  kind: ActorKindSchema,
  name: z.string(),
  metadata: ActorMetadataSchema.nullable(),
  lastSeenAt: z.iso.datetime(),
});
export type ActorSummary = z.infer<typeof ActorSummarySchema>;

export const ActorInputSchema = z.strictObject({
  key: z.string().min(3).max(200).regex(ACTOR_KEY_PATTERN),
  kind: ActorKindSchema,
  name: z.string().min(1).max(120),
  metadata: ActorMetadataSchema.optional(),
});
export type ActorInput = z.infer<typeof ActorInputSchema>;

// ---------------------------------------------------------------------------
// Read models
// ---------------------------------------------------------------------------

const CoverageCountFields = {
  pointCount: NonNegativeIntSchema,
  verifiedPointCount: NonNegativeIntSchema,
  stalePointCount: NonNegativeIntSchema,
  unverifiedPointCount: NonNegativeIntSchema,
  openFindingCount: NonNegativeIntSchema,
  highCriticalFindingCount: NonNegativeIntSchema,
};

export const ProjectSummarySchema = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  repoUrl: z.string().nullable(),
  defaultBranch: z.string(),
  description: z.string(),
  submoduleCount: NonNegativeIntSchema,
  ...CoverageCountFields,
  scanCount: NonNegativeIntSchema,
  learningCount: NonNegativeIntSchema,
  lastScanAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type ProjectSummary = z.infer<typeof ProjectSummarySchema>;

export const SubmoduleSummarySchema = z.object({
  id: z.string(),
  projectId: z.string(),
  projectSlug: z.string(),
  slug: z.string(),
  name: z.string(),
  description: z.string(),
  exposure: ExposureLevelSchema,
  pathGlobs: z.array(z.string()),
  sortOrder: z.number().int(),
  ...CoverageCountFields,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type SubmoduleSummary = z.infer<typeof SubmoduleSummarySchema>;

export const SecurityPointSummarySchema = z.object({
  id: z.string(),
  projectId: z.string(),
  projectSlug: z.string(),
  submoduleId: z.string(),
  submoduleSlug: z.string(),
  submoduleName: z.string(),
  key: z.string(),
  lane: SecurityLaneSchema,
  title: z.string(),
  description: z.string(),
  filePath: z.string(),
  symbol: z.string().nullable(),
  lineStart: z.number().int().nullable(),
  lineEnd: z.number().int().nullable(),
  status: PointStatusSchema,
  verifiedCommit: z.string().nullable(),
  verifiedAt: z.iso.datetime().nullable(),
  verifiedBy: ActorSummarySchema.nullable(),
  notes: z.string(),
  metadata: JsonRecordSchema.nullable(),
  openFindingCount: z.number().int().nonnegative(),
  highestFindingSeverity: FindingSeveritySchema.nullable(),
  tileTone: TileToneSchema,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type SecurityPointSummary = z.infer<typeof SecurityPointSummarySchema>;

export const PointConnectionSummarySchema = z.object({
  id: z.string(),
  projectId: z.string(),
  fromPointId: z.string(),
  fromPointKey: z.string(),
  fromPointTitle: z.string(),
  fromPointLane: SecurityLaneSchema,
  toPointId: z.string(),
  toPointKey: z.string(),
  toPointTitle: z.string(),
  toPointLane: SecurityLaneSchema,
  relation: z.string(),
  note: z.string(),
  createdAt: z.iso.datetime(),
});
export type PointConnectionSummary = z.infer<
  typeof PointConnectionSummarySchema
>;

export const FindingSummarySchema = z.object({
  id: z.string(),
  number: z.number().int().positive(),
  identifier: z.string().regex(FINDING_IDENTIFIER_PATTERN),
  projectId: z.string(),
  projectSlug: z.string(),
  submoduleId: z.string().nullable(),
  submoduleSlug: z.string().nullable(),
  submoduleName: z.string().nullable(),
  scanId: z.string().nullable(),
  fingerprint: z.string().nullable(),
  title: z.string(),
  severity: FindingSeveritySchema,
  category: z.string(),
  cwe: z.string().nullable(),
  impact: z.string(),
  reproductionStatus: ReproductionStatusSchema,
  status: FindingStatusSchema,
  commit: z.string().nullable(),
  trackerIssueKey: z.string().nullable(),
  pointIds: z.array(z.string()),
  pointCount: z.number().int().nonnegative(),
  createdBy: ActorSummarySchema.nullable(),
  updatedBy: ActorSummarySchema.nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type FindingSummary = z.infer<typeof FindingSummarySchema>;

export const FindingDetailSchema = FindingSummarySchema.extend({
  description: z.string(),
  reproduction: z.string(),
  notes: z.string(),
  points: z.array(SecurityPointSummarySchema),
});
export type FindingDetail = z.infer<typeof FindingDetailSchema>;

export const SecurityPointDetailSchema = SecurityPointSummarySchema.extend({
  outgoing: z.array(PointConnectionSummarySchema),
  incoming: z.array(PointConnectionSummarySchema),
  findings: z.array(FindingSummarySchema),
});
export type SecurityPointDetail = z.infer<typeof SecurityPointDetailSchema>;

export const ScanSummarySchema = z.object({
  id: z.string(),
  projectId: z.string(),
  projectSlug: z.string(),
  kind: z.string(),
  title: z.string(),
  commit: z.string().nullable(),
  prNumber: z.number().int().positive().nullable(),
  scope: z.string(),
  summary: z.string(),
  stats: JsonRecordSchema.nullable(),
  actor: ActorSummarySchema.nullable(),
  findingCount: z.number().int().nonnegative(),
  startedAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
});
export type ScanSummary = z.infer<typeof ScanSummarySchema>;

export const LearningSummarySchema = z.object({
  id: z.string(),
  projectId: z.string(),
  projectSlug: z.string(),
  submoduleId: z.string().nullable(),
  submoduleSlug: z.string().nullable(),
  submoduleName: z.string().nullable(),
  title: z.string(),
  body: z.string(),
  tags: z.array(z.string()),
  actor: ActorSummarySchema.nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type LearningSummary = z.infer<typeof LearningSummarySchema>;

// ---------------------------------------------------------------------------
// Attack surface map read model
// ---------------------------------------------------------------------------

export const AttackSurfaceTileSchema = z.object({
  id: z.string(),
  key: z.string(),
  title: z.string(),
  filePath: z.string(),
  symbol: z.string().nullable(),
  status: PointStatusSchema,
  tileTone: TileToneSchema,
  openFindingCount: z.number().int().nonnegative(),
  highestFindingSeverity: FindingSeveritySchema.nullable(),
});
export type AttackSurfaceTile = z.infer<typeof AttackSurfaceTileSchema>;

export const AttackSurfaceLaneSchema = z.object({
  lane: SecurityLaneSchema,
  tiles: z.array(AttackSurfaceTileSchema),
  totalCount: z.number().int().nonnegative(),
  verifiedCount: z.number().int().nonnegative(),
  staleCount: z.number().int().nonnegative(),
  unverifiedCount: z.number().int().nonnegative(),
});
export type AttackSurfaceLane = z.infer<typeof AttackSurfaceLaneSchema>;

export const AttackSurfaceSubmoduleSchema = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  description: z.string(),
  exposure: ExposureLevelSchema,
  pathGlobs: z.array(z.string()),
  sortOrder: z.number().int(),
  verifiedCount: z.number().int().nonnegative(),
  staleCount: z.number().int().nonnegative(),
  unverifiedCount: z.number().int().nonnegative(),
  totalCount: z.number().int().nonnegative(),
  coveragePercent: z.number().min(0).max(100),
  openFindingCount: z.number().int().nonnegative(),
  highCriticalFindingCount: z.number().int().nonnegative(),
  lanes: z.object({
    entry_point: AttackSurfaceLaneSchema,
    trust_boundary: AttackSurfaceLaneSchema,
    access_control: AttackSurfaceLaneSchema,
    sink: AttackSurfaceLaneSchema,
    security_config: AttackSurfaceLaneSchema,
  }),
});
export type AttackSurfaceSubmodule = z.infer<
  typeof AttackSurfaceSubmoduleSchema
>;

export const AttackSurfaceKpisSchema = z.object({
  totalPoints: z.number().int().nonnegative(),
  verifiedPoints: z.number().int().nonnegative(),
  stalePoints: z.number().int().nonnegative(),
  unverifiedPoints: z.number().int().nonnegative(),
  verifiedPercent: z.number().min(0).max(100),
  staleUnverifiedPercent: z.number().min(0).max(100),
  openFindings: z.number().int().nonnegative(),
  highCriticalFindings: z.number().int().nonnegative(),
  mediumFindings: z.number().int().nonnegative(),
});
export type AttackSurfaceKpis = z.infer<typeof AttackSurfaceKpisSchema>;

export const AttackSurfaceMapSchema = z.object({
  project: ProjectSummarySchema,
  kpis: AttackSurfaceKpisSchema,
  submodules: z.array(AttackSurfaceSubmoduleSchema),
});
export type AttackSurfaceMap = z.infer<typeof AttackSurfaceMapSchema>;

// ---------------------------------------------------------------------------
// Live SSE stream frame
// ---------------------------------------------------------------------------

export const SecurityStreamEntitySchema = z.enum([
  "project",
  "submodule",
  "point",
  "connection",
  "finding",
  "scan",
  "learning",
]);
export type SecurityStreamEntity = z.infer<typeof SecurityStreamEntitySchema>;

export const SecurityStreamActionSchema = z.enum([
  "upserted",
  "updated",
  "deleted",
  "stale",
]);
export type SecurityStreamAction = z.infer<typeof SecurityStreamActionSchema>;

export const SecurityStreamFrameSchema = z.object({
  entity: SecurityStreamEntitySchema,
  action: SecurityStreamActionSchema,
  projectSlug: z.string(),
  id: z.string().optional(),
  identifier: z.string().optional(),
  at: z.iso.datetime(),
});
export type SecurityStreamFrame = z.infer<typeof SecurityStreamFrameSchema>;

// ---------------------------------------------------------------------------
// Procedure input & output schemas
// ---------------------------------------------------------------------------

const UuidSchema = z.uuid();
export const FindingRefSchema = z.string().min(1).max(64);
const CommitSchema = z.string().min(4).max(64);
const JsonInputSchema = z.record(z.string(), z.json());

export const DeleteResultSchema = z.object({
  deleted: z.literal(true),
  id: z.string(),
});
export type DeleteResult = z.infer<typeof DeleteResultSchema>;

// Projects

export const GetProjectInputSchema = z
  .object({ slug: ProjectSlugSchema })
  .strict();

export const UpsertProjectInputSchema = z
  .object({
    actor: ActorInputSchema,
    slug: ProjectSlugSchema,
    name: z.string().min(1).max(200),
    repoUrl: z.url().nullable().optional(),
    defaultBranch: z.string().min(1).max(120).optional(),
    description: z.string().max(10_000).optional(),
  })
  .strict();
export type UpsertProjectInput = z.input<typeof UpsertProjectInputSchema>;

export const DeleteProjectInputSchema = z
  .object({
    actor: ActorInputSchema,
    slug: ProjectSlugSchema,
  })
  .strict();

// Submodules

export const ListSubmodulesInputSchema = z
  .object({ projectSlug: ProjectSlugSchema })
  .strict();

export const UpsertSubmoduleInputSchema = z
  .object({
    actor: ActorInputSchema,
    projectSlug: ProjectSlugSchema,
    slug: SubmoduleSlugSchema,
    name: z.string().min(1).max(200),
    description: z.string().max(10_000).optional(),
    exposure: ExposureLevelSchema.optional(),
    pathGlobs: z.array(z.string().min(1).max(300)).max(100).optional(),
    sortOrder: z.number().int().min(-1000).max(100_000).optional(),
  })
  .strict();
export type UpsertSubmoduleInput = z.input<typeof UpsertSubmoduleInputSchema>;

export const DeleteSubmoduleInputSchema = z
  .object({
    actor: ActorInputSchema,
    projectSlug: ProjectSlugSchema,
    slug: SubmoduleSlugSchema,
  })
  .strict();

// Security points & connections

export const ListPointsInputSchema = z
  .object({
    projectSlug: ProjectSlugSchema,
    submoduleSlug: SubmoduleSlugSchema.optional(),
    lane: SecurityLaneSchema.optional(),
    status: PointStatusSchema.optional(),
    search: z.string().max(200).optional(),
    limit: z.number().int().min(1).max(1000).default(500),
  })
  .strict();
export type ListPointsInput = z.input<typeof ListPointsInputSchema>;

export const GetPointInputSchema = z.object({ id: UuidSchema }).strict();

export const UpsertPointItemSchema = z
  .object({
    submoduleSlug: SubmoduleSlugSchema,
    submoduleName: z.string().min(1).max(200).optional(),
    key: z.string().min(1).max(300).optional(),
    lane: SecurityLaneSchema,
    title: z.string().min(1).max(300),
    description: z.string().max(20_000).optional(),
    filePath: z.string().min(1).max(500),
    symbol: z.string().min(1).max(300).nullable().optional(),
    lineStart: z.number().int().positive().nullable().optional(),
    lineEnd: z.number().int().positive().nullable().optional(),
    status: PointStatusSchema.optional(),
    verifiedCommit: CommitSchema.nullable().optional(),
    notes: z.string().max(20_000).optional(),
    metadata: JsonInputSchema.nullable().optional(),
  })
  .strict();
export type UpsertPointItem = z.input<typeof UpsertPointItemSchema>;

export const UpsertPointsInputSchema = z
  .object({
    actor: ActorInputSchema,
    projectSlug: ProjectSlugSchema,
    points: z.array(UpsertPointItemSchema).min(1).max(500),
  })
  .strict();
export type UpsertPointsInput = z.input<typeof UpsertPointsInputSchema>;

export const MarkPointsStaleInputSchema = z
  .object({
    actor: ActorInputSchema,
    projectSlug: ProjectSlugSchema,
    pointIds: z.array(UuidSchema).max(500).optional(),
    changedFiles: z.array(z.string().min(1).max(500)).max(2000).optional(),
    reason: z.string().max(2000).optional(),
  })
  .strict()
  .refine(
    (value) =>
      (value.pointIds !== undefined && value.pointIds.length > 0) ||
      (value.changedFiles !== undefined && value.changedFiles.length > 0),
    "Provide at least one pointId or changedFile",
  );
export type MarkPointsStaleInput = z.input<typeof MarkPointsStaleInputSchema>;

export const MarkPointsStaleResultSchema = z.object({
  updatedCount: z.number().int().nonnegative(),
  pointIds: z.array(z.string()),
});
export type MarkPointsStaleResult = z.infer<typeof MarkPointsStaleResultSchema>;

export const DeletePointInputSchema = z
  .object({
    actor: ActorInputSchema,
    id: UuidSchema,
  })
  .strict();

export const ConnectPointsInputSchema = z
  .object({
    actor: ActorInputSchema,
    projectSlug: ProjectSlugSchema,
    fromPointId: UuidSchema,
    toPointId: UuidSchema,
    relation: z.string().min(1).max(100).default("flows_to"),
    note: z.string().max(5000).default(""),
  })
  .strict();
export type ConnectPointsInput = z.input<typeof ConnectPointsInputSchema>;

export const DisconnectPointsInputSchema = z
  .object({
    actor: ActorInputSchema,
    id: UuidSchema,
  })
  .strict();

// Findings

export const ListFindingsInputSchema = z
  .object({
    projectSlug: ProjectSlugSchema.optional(),
    submoduleSlug: SubmoduleSlugSchema.optional(),
    status: FindingStatusSchema.optional(),
    statuses: z.array(FindingStatusSchema).min(1).optional(),
    severity: FindingSeveritySchema.optional(),
    severities: z.array(FindingSeveritySchema).min(1).optional(),
    category: z.string().min(1).max(200).optional(),
    search: z.string().max(200).optional(),
    focusMode: z.boolean().optional(),
    limit: z.number().int().min(1).max(500).default(200),
    offset: z.number().int().min(0).optional(),
  })
  .strict()
  .refine(
    (value) =>
      value.submoduleSlug === undefined || value.projectSlug !== undefined,
    "submoduleSlug filter requires projectSlug",
  );
export type ListFindingsInput = z.input<typeof ListFindingsInputSchema>;

export const GetFindingInputSchema = z
  .object({ ref: FindingRefSchema })
  .strict();

const FindingMutationOptionalFields = {
  submoduleSlug: SubmoduleSlugSchema.nullable().optional(),
  cwe: z.string().min(1).max(40).nullable().optional(),
  impact: z.string().max(20_000).optional(),
  description: z.string().max(50_000).optional(),
  reproduction: z.string().max(50_000).optional(),
  reproductionStatus: ReproductionStatusSchema.optional(),
  status: FindingStatusSchema.optional(),
  commit: CommitSchema.nullable().optional(),
  trackerIssueKey: z.string().min(1).max(64).nullable().optional(),
  notes: z.string().max(20_000).optional(),
  pointIds: z.array(UuidSchema).max(200).optional(),
};

export const UpsertFindingInputSchema = z
  .object({
    actor: ActorInputSchema,
    projectSlug: ProjectSlugSchema,
    scanId: UuidSchema.nullable().optional(),
    fingerprint: z.string().min(1).max(300).nullable().optional(),
    title: z.string().min(1).max(300),
    severity: FindingSeveritySchema,
    category: z.string().min(1).max(120),
    ...FindingMutationOptionalFields,
  })
  .strict();
export type UpsertFindingInput = z.input<typeof UpsertFindingInputSchema>;

export const UpdateFindingInputSchema = z
  .object({
    actor: ActorInputSchema,
    ref: FindingRefSchema,
    title: z.string().min(1).max(300).optional(),
    severity: FindingSeveritySchema.optional(),
    category: z.string().min(1).max(120).optional(),
    ...FindingMutationOptionalFields,
  })
  .strict();
export type UpdateFindingInput = z.input<typeof UpdateFindingInputSchema>;

export const DeleteFindingInputSchema = z
  .object({
    actor: ActorInputSchema,
    ref: FindingRefSchema,
  })
  .strict();

// Scans

export const ListScansInputSchema = z
  .object({
    projectSlug: ProjectSlugSchema,
    limit: z.number().int().min(1).max(200).default(50),
    offset: z.number().int().min(0).optional(),
  })
  .strict();
export type ListScansInput = z.input<typeof ListScansInputSchema>;

export const GetScanInputSchema = z.object({ id: UuidSchema }).strict();

export const LogScanInputSchema = z
  .object({
    actor: ActorInputSchema,
    projectSlug: ProjectSlugSchema,
    kind: z.string().min(1).max(100).default("custom"),
    title: z.string().min(1).max(300),
    commit: CommitSchema.nullable().optional(),
    prNumber: z.number().int().positive().nullable().optional(),
    scope: z.string().max(5000).default(""),
    summary: z.string().max(50_000).default(""),
    stats: JsonInputSchema.nullable().optional(),
    startedAt: z.iso.datetime({ offset: true }).optional(),
    finishedAt: z.iso.datetime({ offset: true }).nullable().optional(),
  })
  .strict();
export type LogScanInput = z.input<typeof LogScanInputSchema>;

export const DeleteScanInputSchema = z
  .object({
    actor: ActorInputSchema,
    id: UuidSchema,
  })
  .strict();

// Learnings

export const ListLearningsInputSchema = z
  .object({
    projectSlug: ProjectSlugSchema,
    submoduleSlug: SubmoduleSlugSchema.optional(),
    tag: z.string().min(1).max(100).optional(),
    search: z.string().max(200).optional(),
    limit: z.number().int().min(1).max(200).default(100),
    offset: z.number().int().min(0).optional(),
  })
  .strict();
export type ListLearningsInput = z.input<typeof ListLearningsInputSchema>;

export const UpsertLearningInputSchema = z
  .object({
    actor: ActorInputSchema,
    id: UuidSchema.optional(),
    projectSlug: ProjectSlugSchema,
    submoduleSlug: SubmoduleSlugSchema.nullable().optional(),
    title: z.string().min(1).max(300),
    body: z.string().min(1).max(50_000),
    tags: z.array(z.string().min(1).max(80)).max(50).optional(),
  })
  .strict();
export type UpsertLearningInput = z.input<typeof UpsertLearningInputSchema>;

export const DeleteLearningInputSchema = z
  .object({
    actor: ActorInputSchema,
    id: UuidSchema,
  })
  .strict();

// Attack surface map

export const AttackSurfaceMapInputSchema = z
  .object({ projectSlug: ProjectSlugSchema })
  .strict();
