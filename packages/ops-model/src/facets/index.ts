import { z } from "zod";
import {
  RenovateRankedQueueSchema,
  RenovateScanDeprecationSchema,
  RenovateScanAttemptSchema,
} from "@shepherdjerred/ops-model/renovate-ranking.ts";
import {
  clusterFacetShape,
  monorepoCodeReviewProviderShape,
  monorepoCodeReviewShape,
  monorepoFacetShape,
  observabilityFacetShape,
  temporalFacetShape,
} from "./platform-shapes.ts";
import {
  bugsinkFacetShape,
  cloudflareFacetShape,
  flagsFacetShape,
  gitHubFacetShape,
  gitHubRateLimitBucketShape,
  golinkFacetShape,
  analyticsFacetShape,
  tailscaleFacetShape,
  trackerFacetShape,
} from "./service-shapes.ts";

export const FACET_KEYS = [
  "renovate",
  "github",
  "analytics",
  "bugsink",
  "flags",
  "tracker",
  "cloudflare",
  "tailscale",
  "golink",
  "monorepo",
  "cluster",
  "observability",
  "temporal",
] as const;
// Stored facet rows retain the retired `posthog` key during retention.
export const LEGACY_FACET_KEYS = ["posthog"] as const;
export const FacetKeySchema = z
  .enum([...FACET_KEYS, ...LEGACY_FACET_KEYS])
  .transform((key) => (key === "posthog" ? ("analytics" as const) : key));
export type FacetKey = z.infer<typeof FacetKeySchema>;

const StringCountMapSchema = z.record(z.string(), z.number());

/** Renovate dependency dashboard & version-delta enrichment. */
export const RENOVATE_UPDATE_STATES = [
  "awaiting-approval",
  "pending-checks",
  "rate-limited",
  "awaiting-schedule",
  "errored",
  "edited-blocked",
  "ignored",
] as const;
export const RenovateUpdateStateSchema = z.enum(RENOVATE_UPDATE_STATES);
export type RenovateUpdateState = z.infer<typeof RenovateUpdateStateSchema>;

export const RENOVATE_IMPACT_LEVELS = [
  "none",
  "low",
  "medium",
  "high",
  "breaking",
] as const;
export const RenovateImpactLevelSchema = z.enum(RENOVATE_IMPACT_LEVELS);
export type RenovateImpactLevel = z.infer<typeof RenovateImpactLevelSchema>;

export const RENOVATE_EVIDENCE_SOURCES = [
  "official-announcement",
  "github-releases",
  "github-tags",
  "github-compare",
  "changelog-file",
  "registry-metadata",
  "pr-body",
  "web-research",
  "none",
] as const;
export const RenovateEvidenceSourceSchema = z.enum(RENOVATE_EVIDENCE_SOURCES);
export type RenovateEvidenceSource = z.infer<
  typeof RenovateEvidenceSourceSchema
>;

export const RENOVATE_ENRICHMENT_REASONS = [
  "notes-found",
  "digest-only",
  "verified-no-notes",
  "no-github-releases",
  "tag-format-unmatched",
  "no-source-resolved",
  "notes-empty",
  "truncated",
  "fetch-failed",
  "synthesis-failed",
  "research-deferred",
] as const;
export const RenovateEnrichmentReasonSchema = z.enum(
  RENOVATE_ENRICHMENT_REASONS,
);
export type RenovateEnrichmentReason = z.infer<
  typeof RenovateEnrichmentReasonSchema
>;

export const RENOVATE_HIGHLIGHT_CATEGORIES = [
  "security",
  "breaking",
  "feature",
  "fix",
  "perf",
  "deprecation",
  "ops",
] as const;
export const RenovateHighlightCategorySchema = z.enum(
  RENOVATE_HIGHLIGHT_CATEGORIES,
);
export type RenovateHighlightCategory = z.infer<
  typeof RenovateHighlightCategorySchema
>;

export const RenovateHighlightSchema = z.object({
  category: RenovateHighlightCategorySchema,
  text: z.string().min(1).max(300),
});
export type RenovateHighlight = z.infer<typeof RenovateHighlightSchema>;

export const RENOVATE_LINK_KINDS = [
  "announcement",
  "release",
  "compare",
  "changelog",
  "migration",
  "registry",
  "repo",
  "docs",
] as const;
export const RenovateLinkKindSchema = z.enum(RENOVATE_LINK_KINDS);
export type RenovateLinkKind = z.infer<typeof RenovateLinkKindSchema>;

export const RenovateLinkSchema = z.object({
  kind: RenovateLinkKindSchema,
  label: z.string().min(1).max(80),
  url: z.url({ protocol: /^https$/u }),
  primary: z.boolean().optional(),
});
export type RenovateLink = z.infer<typeof RenovateLinkSchema>;

export const RENOVATE_ATTEMPT_OUTCOMES = [
  "hit",
  "partial",
  "miss",
  "skipped",
  "error",
] as const;
export const RenovateAttemptOutcomeSchema = z.enum(RENOVATE_ATTEMPT_OUTCOMES);
export type RenovateAttemptOutcome = z.infer<
  typeof RenovateAttemptOutcomeSchema
>;

export const RenovateAttemptSchema = z.object({
  source: z.string().min(1).max(40),
  url: z.url({ protocol: /^https$/u }).optional(),
  outcome: RenovateAttemptOutcomeSchema,
  detail: z.string().min(1).max(240),
  checkedAt: z.iso.datetime(),
});
export type RenovateAttempt = z.infer<typeof RenovateAttemptSchema>;

export const RENOVATE_UPDATE_TYPES = [
  "major",
  "minor",
  "patch",
  "digest",
  "pin",
  "unknown",
] as const;
export const RenovateUpdateTypeSchema = z.enum(RENOVATE_UPDATE_TYPES);
export type RenovateUpdateType = z.infer<typeof RenovateUpdateTypeSchema>;

export const RenovateVersionDeltaSchema = z.object({
  cacheKey: z.string(),
  generatedAt: z.iso.datetime(),
  runningVersion: z.string().nullable(),
  pinnedVersion: z.string().nullable(),
  targetVersion: z.string(),
  effectiveFromVersion: z.string().nullable(),
  versionsBehindCount: z.number().nullable(),
  headline: z.string().min(1).max(160).optional(),
  summary: z.string(),
  impactLevel: RenovateImpactLevelSchema,
  breakingChanges: z.array(z.string()),
  migrationNotes: z.array(z.string().min(1).max(300)).max(6).optional(),
  highlights: z.array(z.string()),
  categorizedHighlights: z.array(RenovateHighlightSchema).max(10).optional(),
  repoRelevance: z.string(),
  evidenceSource: RenovateEvidenceSourceSchema,
  evidenceComplete: z.boolean().optional(),
  synthesisSucceeded: z.boolean().optional(),
  reason: RenovateEnrichmentReasonSchema.optional(),
  compareUrl: z.string().optional(),
  releaseUrls: z.array(z.string()),
  bestLinks: z.array(RenovateLinkSchema).max(12).optional(),
  attempts: z.array(RenovateAttemptSchema).max(20).optional(),
});
export type RenovateVersionDelta = z.infer<typeof RenovateVersionDeltaSchema>;

export const RenovateCandidateEnrichmentSchema = z.object({
  packageName: z.string().min(1),
  sourceKey: z.string().optional(),
  state: z.enum(["pending", "complete", "partial", "unavailable"]),
  checkedAt: z.iso.datetime().optional(),
  reason: RenovateEnrichmentReasonSchema.optional(),
  currentVersion: z.string().nullish(),
  targetVersion: z.string().nullish(),
  currentDigest: z.string().nullish(),
  targetDigest: z.string().nullish(),
  delta: RenovateVersionDeltaSchema.optional(),
});
export type RenovateCandidateEnrichment = z.infer<
  typeof RenovateCandidateEnrichmentSchema
>;

export const RenovateItemSchema = z.object({
  id: z.string(),
  branch: z.string(),
  title: z.string(),
  packageName: z.string(),
  datasource: z.string().optional(),
  ecosystem: z.string(),
  updateType: RenovateUpdateTypeSchema,
  state: RenovateUpdateStateSchema,
  checked: z.boolean(),
  prNumber: z.number().optional(),
  prUrl: z.string().optional(),
  checks: z.string().optional(),
  exactHeadApproved: z.boolean().optional(),
  mergeable: z.string().optional(),
  halfUpgrade: z.boolean().optional(),
  runningVersion: z.string().nullable().optional(),
  pinnedVersion: z.string().nullable().optional(),
  targetVersion: z.string().nullable().optional(),
  consumers: z.array(z.string()).default([]),
  delta: RenovateVersionDeltaSchema.optional(),
});
export type RenovateItem = z.infer<typeof RenovateItemSchema>;
export type RenovateItemInput = z.input<typeof RenovateItemSchema>;

export const RenovateFacetSchema = z.object({
  ranking: RenovateRankedQueueSchema.optional(),
  latestAttempt: RenovateScanAttemptSchema.optional(),
  enrichmentByCandidate: z
    .record(z.string(), z.array(RenovateCandidateEnrichmentSchema))
    .optional(),
  issueNumber: z.number().nullable(),
  issueUrl: z.string().optional(),
  truncated: z.boolean(),
  lookupWarnings: z.array(z.string()),
  deprecations: z.array(RenovateScanDeprecationSchema),
  counts: z.record(RenovateUpdateStateSchema, z.number()),
  openPrCount: z.number(),
  prConcurrentLimit: z.number().default(3),
  // Older facets required a successful history read. When false, the
  // legacy counts and recentMerged are placeholders, not observations.
  mergeHistoryAvailable: z.boolean().optional(),
  merged7dCount: z.number(),
  merged30dCount: z.number(),
  medianMergeHours: z.number().nullable(),
  llmEnrichedCount: z.number(),
  llmBreakingCount: z.number(),
  ecosystemCounts: StringCountMapSchema,
  updateTypeCounts: StringCountMapSchema,
  items: z.array(RenovateItemSchema),
  recentMerged: z.array(
    z.object({
      number: z.number(),
      title: z.string(),
      url: z.string(),
      mergedAt: z.string(),
      branch: z.string().optional(),
    }),
  ),
});
export type RenovateFacet = z.infer<typeof RenovateFacetSchema>;
export type RenovateFacetInput = z.input<typeof RenovateFacetSchema>;
export type RenovateDeprecation = RenovateFacet["deprecations"][number];
export type RenovateRecentMerged = RenovateFacet["recentMerged"][number];

/** GitHub PR queue, recent merges, and API rate limits. */
export const GitHubRateLimitBucketSchema = z.object(gitHubRateLimitBucketShape);
export type GitHubRateLimitBucket = z.infer<typeof GitHubRateLimitBucketSchema>;
export const GitHubFacetSchema = z.object(gitHubFacetShape);
export type GitHubFacet = z.infer<typeof GitHubFacetSchema>;
export type GitHubOpenPr = GitHubFacet["openPrs"][number];
export type GitHubMergedPr = GitHubFacet["merged7d"][number];

/** First-party analytics traffic, web vitals, exceptions, and funnels. */
export const AnalyticsFacetSchema = z.object(analyticsFacetShape);
export type AnalyticsFacet = z.infer<typeof AnalyticsFacetSchema>;
export type AnalyticsSite = AnalyticsFacet["sites"][number];
export type AnalyticsTopPage = AnalyticsFacet["topPages"][number];
export type AnalyticsTopReferrer = AnalyticsFacet["topReferrers"][number];
export type AnalyticsFunnel = AnalyticsFacet["funnels"][number];
export type AnalyticsFunnelStep = AnalyticsFunnel["steps"][number];

/** Bugsink projects and top unresolved error issues. */
export const BugsinkFacetSchema = z.object(bugsinkFacetShape);
export type BugsinkFacet = z.infer<typeof BugsinkFacetSchema>;
export type BugsinkProjectSummary = BugsinkFacet["projects"][number];
export type BugsinkTopIssue = BugsinkFacet["topIssues"][number];

/** Flags managed inventory, drift status, and default-off exceptions. */
export const FlagsNamespaceStatusSchema = z.enum([
  "ok",
  "drift",
  "missing",
  "unknown",
]);
export type FlagsNamespaceStatus = z.infer<typeof FlagsNamespaceStatusSchema>;
export const FlagsFacetSchema = z.object(flagsFacetShape);
export type FlagsFacet = z.infer<typeof FlagsFacetSchema>;
export type FlagsNamespaceSummary = FlagsFacet["namespaces"][number];
export type FlagsFlagSummary = FlagsFacet["flags"][number];

/** Tracker open work, triage queue, active Forum notices, and projects. */
export const TrackerFacetSchema = z.object(trackerFacetShape);
export type TrackerFacet = z.infer<typeof TrackerFacetSchema>;
export type TrackerNotice = TrackerFacet["activeNotices"][number];
export type TrackerProjectSummary = TrackerFacet["projects"][number];
export type TrackerUrgentIssue = TrackerFacet["urgentIssues"][number];

/** Cloudflare domains, email/DNS security posture, R2 buckets, and tunnels. */
export const CloudflareCheckStatusSchema = z.enum(["ok", "warn", "missing"]);
export type CloudflareCheckStatus = z.infer<typeof CloudflareCheckStatusSchema>;
export const CloudflareFacetSchema = z.object(cloudflareFacetShape);
export type CloudflareFacet = z.infer<typeof CloudflareFacetSchema>;
export type CloudflareDomain = CloudflareFacet["domains"][number];
export type CloudflareR2Bucket = CloudflareFacet["r2Buckets"][number];
export type CloudflareTunnelRoute = CloudflareFacet["tunnelRoutes"][number];

/** Tailscale tailnet devices, key expiry, and cluster ingress services. */
export const TailscaleFacetSchema = z.object(tailscaleFacetShape);
export type TailscaleFacet = z.infer<typeof TailscaleFacetSchema>;
export type TailscaleDevice = TailscaleFacet["devices"][number];

/** Golink shortlinks across manual and dynamic resolution tiers. */
export const GolinkFacetSchema = z.object(golinkFacetShape);
export type GolinkFacet = z.infer<typeof GolinkFacetSchema>;
export type GolinkLink = GolinkFacet["links"][number];

/** Monorepo workspace packages, Turborepo cache performance, and audits. */
export const MonorepoAuditStatusSchema = z.enum([
  "ok",
  "warning",
  "error",
  "unknown",
]);
export type MonorepoAuditStatus = z.infer<typeof MonorepoAuditStatusSchema>;
export const CodeReviewProviderTierSchema = z.enum(["free", "paid"]);
export type CodeReviewProviderTier = z.infer<
  typeof CodeReviewProviderTierSchema
>;
export const CodeReviewProviderPoolStatusSchema = z.enum([
  "ready",
  "cooldown",
  "standby",
  "disabled",
  "unknown",
]);
export type CodeReviewProviderPoolStatus = z.infer<
  typeof CodeReviewProviderPoolStatusSchema
>;
export const MonorepoCodeReviewProviderSchema = z.object(
  monorepoCodeReviewProviderShape,
);
export type MonorepoCodeReviewProvider = z.infer<
  typeof MonorepoCodeReviewProviderSchema
>;
export const MonorepoCodeReviewSchema = z.object(monorepoCodeReviewShape);
export type MonorepoCodeReview = z.infer<typeof MonorepoCodeReviewSchema>;
export const MonorepoFacetSchema = z.object(monorepoFacetShape);
export type MonorepoFacet = z.infer<typeof MonorepoFacetSchema>;
export type MonorepoPackage = MonorepoFacet["packages"][number];
export type MonorepoExpensiveTask = MonorepoFacet["expensiveTasks"][number];
export type MonorepoAudit = MonorepoFacet["audits"][number];

/** Cluster nodes, workloads, databases, ZFS/NVMe storage, SeaweedFS, ArgoCD. */
export const ClusterDatabaseEngineSchema = z.enum(["postgres", "mariadb"]);
export type ClusterDatabaseEngine = z.infer<typeof ClusterDatabaseEngineSchema>;
export const ClusterFacetSchema = z.object(clusterFacetShape);
export type ClusterFacet = z.infer<typeof ClusterFacetSchema>;
export type ClusterNode = ClusterFacet["nodes"][number];
export type ClusterWorkloadSummary = ClusterFacet["workloadSummary"];
export type ClusterWorkload = ClusterFacet["workloads"][number];
export type ClusterDatabase = ClusterFacet["databases"][number];
export type ClusterZpool = ClusterFacet["zpools"][number];
export type ClusterNvmeDrive = ClusterFacet["nvmeDrives"][number];
export type ClusterSeaweedfs = ClusterFacet["seaweedfs"];
export type ClusterArgoApp = ClusterFacet["argoApps"][number];

/** Observability stack health across Prometheus, Loki, Tempo, and Grafana. */
export const ObservabilityFacetSchema = z.object(observabilityFacetShape);
export type ObservabilityFacet = z.infer<typeof ObservabilityFacetSchema>;
export type ObservabilityPrometheus = ObservabilityFacet["prometheus"];
export type ObservabilityLoki = ObservabilityFacet["loki"];
export type ObservabilityTempo = ObservabilityFacet["tempo"];
export type ObservabilityGrafana = ObservabilityFacet["grafana"];
export type ObservabilityGrafanaDashboard =
  ObservabilityGrafana["dashboards"][number];

/** Temporal worker pools and declarative schedule fleet health. */
export const TemporalFacetSchema = z.object(temporalFacetShape);
export type TemporalFacet = z.infer<typeof TemporalFacetSchema>;
export type TemporalWorkerPool = TemporalFacet["workerPools"][number];
export type TemporalScheduleSummary = TemporalFacet["scheduleSummary"];
export type TemporalScheduleItem = TemporalFacet["schedules"][number];

export const FACET_SCHEMAS = {
  renovate: RenovateFacetSchema,
  github: GitHubFacetSchema,
  analytics: AnalyticsFacetSchema,
  bugsink: BugsinkFacetSchema,
  flags: FlagsFacetSchema,
  tracker: TrackerFacetSchema,
  cloudflare: CloudflareFacetSchema,
  tailscale: TailscaleFacetSchema,
  golink: GolinkFacetSchema,
  monorepo: MonorepoFacetSchema,
  cluster: ClusterFacetSchema,
  observability: ObservabilityFacetSchema,
  temporal: TemporalFacetSchema,
} as const satisfies Record<FacetKey, z.ZodType>;
export type FacetSchemaMap = typeof FACET_SCHEMAS;
export type FacetByKey = {
  [K in FacetKey]: z.infer<FacetSchemaMap[K]>;
};

const OpsFacetsObjectSchema = z.object({
  renovate: RenovateFacetSchema.optional(),
  github: GitHubFacetSchema.optional(),
  analytics: AnalyticsFacetSchema.optional(),
  // Retired key. Reads become `analytics`; a stored `analytics` value wins.
  posthog: AnalyticsFacetSchema.optional(),
  bugsink: BugsinkFacetSchema.optional(),
  flags: FlagsFacetSchema.optional(),
  tracker: TrackerFacetSchema.optional(),
  cloudflare: CloudflareFacetSchema.optional(),
  tailscale: TailscaleFacetSchema.optional(),
  golink: GolinkFacetSchema.optional(),
  monorepo: MonorepoFacetSchema.optional(),
  cluster: ClusterFacetSchema.optional(),
  observability: ObservabilityFacetSchema.optional(),
  temporal: TemporalFacetSchema.optional(),
});
type NormalizedOpsFacets = Omit<
  z.output<typeof OpsFacetsObjectSchema>,
  "posthog"
>;
export const OpsFacetsSchema = OpsFacetsObjectSchema.transform(
  ({ posthog, analytics, ...rest }): NormalizedOpsFacets => {
    const facet = analytics ?? posthog;
    return facet === undefined ? rest : { ...rest, analytics: facet };
  },
);
export type OpsFacets = z.infer<typeof OpsFacetsSchema>;
export type OpsFacetsInput = z.input<typeof OpsFacetsSchema>;

export const parseOpsFacets = (value: unknown): OpsFacets =>
  OpsFacetsSchema.parse(value);
