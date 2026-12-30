import { z } from "zod";
import { EventDetailSchema } from "#shared/event-contract.ts";
import { IssueIdentifierSchema, IssueRefSchema } from "./issue-identifier.ts";

export const DEFAULT_PUBLIC_INGEST_HOST = "https://logging.sjer.red";
export const DEFAULT_TAILNET_CONSOLE_URL = "https://errors.tailnet-1a49.ts.net";
export const DEFAULT_TRACKER_BASE_URL = "https://tracker.tailnet-1a49.ts.net";

/** Newest events kept per issue unless a project chooses otherwise. */
export const DEFAULT_RETENTION_MAX_EVENTS = 200;

export const ProjectSlugSchema = z
  .string()
  .min(1)
  .max(50)
  .regex(/^[a-z0-9][a-z0-9-_]*$/u);

export const IssueStateSchema = z.enum([
  "OPEN",
  "RESOLVED",
  "RESOLVED_NEXT_RELEASE",
  "MUTED",
]);
export type IssueState = z.infer<typeof IssueStateSchema>;

export const IssueFilterTabSchema = z.enum([
  "unresolved",
  "regressed",
  "muted",
  "resolved",
  "all",
]);
export type IssueFilterTab = z.infer<typeof IssueFilterTabSchema>;

export const ErrorLevelSchema = z.enum([
  "fatal",
  "error",
  "warning",
  "log",
  "info",
  "debug",
]);
export type ErrorLevel = z.infer<typeof ErrorLevelSchema>;

export const ViewerSchema = z.object({
  login: z.string().nullable(),
  displayName: z.string().nullable(),
});
export type Viewer = z.infer<typeof ViewerSchema>;

export const ProjectSummarySchema = z.object({
  id: z.number().int().positive(),
  slug: z.string(),
  name: z.string(),
  publicKey: z.string(),
  dsn: z.string(),
  legacyDsn: z.string(),
  digestedEventCount: z.number().int().nonnegative(),
  storedEventCount: z.number().int().nonnegative(),
  unresolvedCount: z.number().int().nonnegative(),
  regressedCount: z.number().int().nonnegative(),
  mutedCount: z.number().int().nonnegative(),
  activeIssues7d: z.number().int().nonnegative(),
  alertOnNewIssue: z.boolean(),
  alertOnRegression: z.boolean(),
  retentionMaxEvents: z.number().int().positive(),
  createdAt: z.string(),
});
export type ProjectSummary = z.infer<typeof ProjectSummarySchema>;

export const CreateProjectInputSchema = z.object({
  name: z.string().trim().min(1).max(255),
  slug: ProjectSlugSchema.optional(),
  alertOnNewIssue: z.boolean().default(true),
  alertOnRegression: z.boolean().default(true),
  retentionMaxEvents: z
    .number()
    .int()
    .min(1)
    .max(1000)
    .default(DEFAULT_RETENTION_MAX_EVENTS),
});
export type CreateProjectInput = z.infer<typeof CreateProjectInputSchema>;

export const UpdateProjectInputSchema = z.object({
  name: z.string().trim().min(1).max(255).optional(),
  alertOnNewIssue: z.boolean().optional(),
  alertOnRegression: z.boolean().optional(),
  retentionMaxEvents: z.number().int().min(1).max(1000).optional(),
});
export type UpdateProjectInput = z.infer<typeof UpdateProjectInputSchema>;

export const IssueListItemSchema = z.object({
  id: z.uuid(),
  identifier: IssueIdentifierSchema.optional(),
  projectId: z.number().int().positive(),
  projectSlug: z.string(),
  projectName: z.string(),
  primaryFingerprint: z.string(),
  type: z.string(),
  value: z.string(),
  transaction: z.string(),
  level: z.string(),
  state: IssueStateSchema,
  resolvedInRelease: z.string().nullable(),
  regressedCount: z.number().int().nonnegative(),
  digestedEventCount: z.number().int().nonnegative(),
  storedEventCount: z.number().int().nonnegative(),
  firstSeen: z.string(),
  lastSeen: z.string(),
  lastRelease: z.string().nullable(),
  trackerIssueIdentifier: z.string().nullable(),
  revision: z.number().int().positive(),
});
export type IssueListItem = z.infer<typeof IssueListItemSchema>;

export const IssueSortSchema = z.enum(["last_seen", "events", "first_seen"]);
export type IssueSort = z.infer<typeof IssueSortSchema>;

export const SortOrderSchema = z.enum(["asc", "desc"]);
export type SortOrder = z.infer<typeof SortOrderSchema>;

export const IssueListQuerySchema = z.object({
  project: z.string().trim().min(1).optional(),
  tab: IssueFilterTabSchema.optional(),
  state: IssueStateSchema.optional(),
  q: z.string().trim().max(500).optional(),
  release: z.string().trim().max(250).optional(),
  hasTrackerIssue: z.enum(["true", "false"]).optional(),
  sort: IssueSortSchema.default("last_seen"),
  order: SortOrderSchema.default("desc"),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type IssueListQuery = z.infer<typeof IssueListQuerySchema>;

export const IssueListResponseSchema = z.object({
  items: z.array(IssueListItemSchema),
  nextCursor: z.string().nullable(),
});
export type IssueListResponse = z.infer<typeof IssueListResponseSchema>;

export const UpdateIssueStateInputSchema = z.object({
  state: IssueStateSchema,
  resolvedInRelease: z.string().trim().min(1).max(250).nullable().optional(),
  expectedRevision: z.number().int().positive().optional(),
});
export type UpdateIssueStateInput = z.infer<typeof UpdateIssueStateInputSchema>;

export const BulkUpdateIssuesInputSchema = z.object({
  ids: z.array(IssueRefSchema).min(1).max(200),
  state: IssueStateSchema,
  resolvedInRelease: z.string().trim().min(1).max(250).nullable().optional(),
});
export type BulkUpdateIssuesInput = z.infer<typeof BulkUpdateIssuesInputSchema>;

export const BulkUpdateIssuesResponseSchema = z.object({
  updatedCount: z.number().int().nonnegative(),
  items: z.array(IssueListItemSchema),
});
export type BulkUpdateIssuesResponse = z.infer<
  typeof BulkUpdateIssuesResponseSchema
>;

export const TrackerTriageUrgencySchema = z.enum(["high", "medium", "low"]);
export type TrackerTriageUrgency = z.infer<typeof TrackerTriageUrgencySchema>;

export const TrackerTriageImpactSchema = z.enum(["high", "medium", "low"]);
export type TrackerTriageImpact = z.infer<typeof TrackerTriageImpactSchema>;

export const TrackerTriageEffortSchema = z.enum(["xs", "s", "m", "l", "xl"]);
export type TrackerTriageEffort = z.infer<typeof TrackerTriageEffortSchema>;

export const CreateTrackerIssueInputSchema = z.object({
  title: z.string().trim().min(1).max(300).optional(),
  urgency: TrackerTriageUrgencySchema.default("medium"),
  impact: TrackerTriageImpactSchema.default("medium"),
  effort: TrackerTriageEffortSchema.default("s"),
});
export type CreateTrackerIssueInput = z.infer<
  typeof CreateTrackerIssueInputSchema
>;

export const CreateTrackerIssueResponseSchema = z.object({
  trackerIssueIdentifier: z.string(),
  trackerUrl: z.string(),
  created: z.boolean(),
  issue: IssueListItemSchema,
});
export type CreateTrackerIssueResponse = z.infer<
  typeof CreateTrackerIssueResponseSchema
>;

export const IssueDetailSchema = IssueListItemSchema.extend({
  fingerprints: z.array(z.string()),
  latestEvent: EventDetailSchema.nullable(),
});
export type IssueDetail = z.infer<typeof IssueDetailSchema>;

export const ReleaseItemSchema = z.object({
  id: z.uuid(),
  projectId: z.number().int().positive(),
  projectSlug: z.string(),
  version: z.string(),
  releasedAt: z.string(),
});
export type ReleaseItem = z.infer<typeof ReleaseItemSchema>;

export const CreateReleaseInputSchema = z.object({
  project: z.union([z.number().int().positive(), z.string().min(1)]),
  version: z.string().trim().min(1).max(250),
  releasedAt: z.iso.datetime().optional(),
});
export type CreateReleaseInput = z.infer<typeof CreateReleaseInputSchema>;

export const ReleaseListResponseSchema = z.object({
  items: z.array(ReleaseItemSchema),
});
export type ReleaseListResponse = z.infer<typeof ReleaseListResponseSchema>;

export const OverviewResponseSchema = z.object({
  viewer: ViewerSchema,
  totalUnresolved: z.number().int().nonnegative(),
  totalRegressed: z.number().int().nonnegative(),
  activeIssues7d: z.number().int().nonnegative(),
  events24h: z.number().int().nonnegative(),
  totalDigestedEvents: z.number().int().nonnegative(),
  totalStoredEvents: z.number().int().nonnegative(),
  projects: z.array(ProjectSummarySchema),
  attentionIssues: z.array(IssueListItemSchema),
});
export type OverviewResponse = z.infer<typeof OverviewResponseSchema>;

export const OpsProjectSummarySchema = z.object({
  id: z.number().int().positive(),
  slug: z.string(),
  name: z.string(),
  url: z.string(),
  activeIssues7d: z.number().int().nonnegative(),
  staleIssues: z.number().int().nonnegative(),
  mutedIssues: z.number().int().nonnegative(),
  digestedEventsTotal: z.number().int().nonnegative(),
  topIssueTitle: z.string().optional(),
});
export type OpsProjectSummary = z.infer<typeof OpsProjectSummarySchema>;

export const OpsTopIssueSchema = z.object({
  id: z.uuid(),
  identifier: IssueIdentifierSchema.optional(),
  projectSlug: z.string(),
  type: z.string(),
  value: z.string(),
  transaction: z.string(),
  events: z.number().int().nonnegative(),
  firstSeen: z.string(),
  lastSeen: z.string(),
  muted: z.boolean(),
  trackerIssueIdentifier: z.string().nullable(),
  url: z.string(),
});
export type OpsTopIssue = z.infer<typeof OpsTopIssueSchema>;

export const OpsSummaryResponseSchema = z.object({
  totalUnresolved: z.number().int().nonnegative(),
  totalDigestedEvents: z.number().int().nonnegative(),
  projects: z.array(OpsProjectSummarySchema),
  topIssues: z.array(OpsTopIssueSchema),
});
export type OpsSummaryResponse = z.infer<typeof OpsSummaryResponseSchema>;

export const ProjectListResponseSchema = z.object({
  items: z.array(ProjectSummarySchema),
});
export type ProjectListResponse = z.infer<typeof ProjectListResponseSchema>;

export const EventListQuerySchema = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type EventListQuery = z.infer<typeof EventListQuerySchema>;

export const StacktraceResponseSchema = z.object({
  id: z.uuid(),
  eventId: z.string(),
  issueId: z.uuid(),
  stacktraceMd: z.string(),
});
export type StacktraceResponse = z.infer<typeof StacktraceResponseSchema>;

// tRPC procedure inputs: the REST path parameters become named fields.

/** A project by numeric id or slug, as `/api/v1/projects/:idOrSlug` takes it. */
export const ProjectRefInputSchema = z.object({
  idOrSlug: z.string().trim().min(1),
});

/** An issue or event by id, as `/api/v1/issues/:id` takes it. */
export const IdInputSchema = z.object({ id: z.string().trim().min(1) });

export const UpdateProjectRequestSchema = UpdateProjectInputSchema.extend(
  ProjectRefInputSchema.shape,
);
export type UpdateProjectRequest = z.infer<typeof UpdateProjectRequestSchema>;

export const UpdateIssueStateRequestSchema = UpdateIssueStateInputSchema.extend(
  IdInputSchema.shape,
);
export type UpdateIssueStateRequest = z.infer<
  typeof UpdateIssueStateRequestSchema
>;

export const CreateTrackerIssueRequestSchema =
  CreateTrackerIssueInputSchema.extend(IdInputSchema.shape);
export type CreateTrackerIssueRequest = z.infer<
  typeof CreateTrackerIssueRequestSchema
>;

export const IssueEventsInputSchema = EventListQuerySchema.extend(
  IdInputSchema.shape,
);
export type IssueEventsInput = z.input<typeof IssueEventsInputSchema>;

export const ReleaseListInputSchema = z.object({
  project: z.string().trim().optional(),
});

const DEFAULT_RETENTION_DAYS = 90;
const DEFAULT_RETENTION_BATCH_SIZE = 100;
const MAX_RETENTION_BATCH_SIZE = 500;

export const RetentionPolicyInputSchema = z.object({
  dryRun: z.boolean().default(true),
  retentionDays: z
    .number()
    .int()
    .min(1)
    .max(3650)
    .default(DEFAULT_RETENTION_DAYS),
  batchSize: z
    .number()
    .int()
    .min(1)
    .max(MAX_RETENTION_BATCH_SIZE)
    .default(DEFAULT_RETENTION_BATCH_SIZE),
  project: z.string().trim().min(1).optional(),
  excludeIssueIds: z.array(IssueRefSchema).max(500).optional(),
});
export type RetentionPolicyInput = z.infer<typeof RetentionPolicyInputSchema>;

export const RetentionPolicyResponseSchema = z.object({
  dryRun: z.boolean(),
  cutoff: z.string(),
  retentionDays: z.number().int().positive(),
  batchSize: z.number().int().positive(),
  eligibleIssueCount: z.number().int().nonnegative(),
  eligibleEventCount: z.number().int().nonnegative(),
  deletedIssueCount: z.number().int().nonnegative(),
  deletedEventCount: z.number().int().nonnegative(),
  sampleIssueIds: z.array(z.uuid()),
  hasMore: z.boolean(),
});
export type RetentionPolicyResponse = z.infer<
  typeof RetentionPolicyResponseSchema
>;

export function buildProjectDsn(
  publicKey: string,
  projectId: number,
  ingestOrigin = DEFAULT_PUBLIC_INGEST_HOST,
): string {
  const parsed = new URL(ingestOrigin);
  parsed.username = publicKey;
  parsed.pathname = `/${String(projectId)}`;
  parsed.search = "";
  parsed.hash = "";
  return parsed.toString();
}
