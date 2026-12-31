import { z } from "zod";

export const RENOVATE_MAX_SCAN_AGE_MS = 36 * 60 * 60 * 1000;
export const RENOVATE_MIN_RELEASE_AGE_MS = 30 * 24 * 60 * 60 * 1000;
export const RENOVATE_SECURITY_CRITICAL_MIN_RELEASE_AGE_MS = 0;
export const RENOVATE_SECURITY_HIGH_MIN_RELEASE_AGE_MS = 24 * 60 * 60 * 1000;
const CommitShaSchema = z.string().regex(/^[a-f0-9]{40}$/u);
const UpstreamUrlSchema = z.url({ protocol: /^https?$/u });

export const RenovateTargetSchema = z.object({
  manager: z.string().min(1),
  datasource: z.string().nullable(),
  packageName: z.string().min(1),
  filePath: z.string().min(1),
  currentValue: z.string().nullable(),
  targetValue: z.string().min(1),
  currentVersion: z.string().nullable(),
  targetVersion: z.string().nullable(),
  currentDigest: z.string().nullable().default(null),
  digest: z.string().nullable(),
  lookupName: z.string().min(1).optional(),
  installedVersion: z.string().nullable().optional(),
  updateType: z.string().optional(),
  sourceUrl: UpstreamUrlSchema.optional(),
  changelogUrl: UpstreamUrlSchema.optional(),
  registryUrl: UpstreamUrlSchema.optional(),
  versioning: z.string().min(1).optional(),
});
export type RenovateTarget = z.infer<typeof RenovateTargetSchema>;

const urgency = ["high", "medium", "low"] as const;
const effort = ["xs", "s", "m", "l", "xl", "unknown"] as const;

export const SecurityAdvisorySeveritySchema = z.enum([
  "CRITICAL",
  "HIGH",
  "MEDIUM",
  "LOW",
]);
export type SecurityAdvisorySeverity = z.infer<
  typeof SecurityAdvisorySeveritySchema
>;

export const SecurityAdvisorySchema = z.object({
  ids: z.array(z.string().min(1)).min(1),
  maxSeverity: SecurityAdvisorySeveritySchema,
  source: z.enum(["osv", "trivy", "release-notes"]),
});
export type SecurityAdvisory = z.infer<typeof SecurityAdvisorySchema>;

export const RankedRenovateUpdateSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  ecosystem: z.string().min(1),
  targets: z.array(RenovateTargetSchema).min(1),
  urgency: z.enum(urgency),
  effort: z.enum(effort),
  needed: z.boolean(),
  rationale: z.string().min(1),
  evidenceUrls: z.array(UpstreamUrlSchema),
  bake: z.object({
    state: z.enum(["ready", "waiting", "unknown"]),
    eligibleAt: z.iso.datetime().nullable(),
    // Older snapshots did not verify every member of a group. Keep them
    // readable for diagnostics, but never admit them for publication.
    latestReleaseAt: z.iso.datetime().optional(),
    reason: z.string().min(1),
  }),
  blockers: z.array(z.string()),
  manualBlockers: z.array(z.string()).optional(),
  securityAdvisory: SecurityAdvisorySchema.optional(),
});
export type RankedRenovateUpdate = z.infer<typeof RankedRenovateUpdateSchema>;

export const RenovateScanDeprecationSchema = z.object({
  current: z.string(),
  replacement: z.string().nullable(),
  notes: z.string().optional(),
});
export type RenovateScanDeprecation = z.infer<
  typeof RenovateScanDeprecationSchema
>;

const RenovateScanExclusionSchema = z.object({
  manager: z.string(),
  datasource: z.string().nullable(),
  packageName: z.string(),
  filePath: z.string(),
  reason: z.string(),
});
export type RenovateScanExclusion = z.infer<typeof RenovateScanExclusionSchema>;

export const RenovateRankingSnapshotSchema = z.object({
  scannedAt: z.iso.datetime(),
  baseSha: CommitShaSchema,
  coverage: z.enum(["complete", "partial"]),
  warnings: z.array(z.string()),
  candidates: z.array(RankedRenovateUpdateSchema),
  renovateVersion: z.string().min(1).optional(),
  lookupWarnings: z.array(z.string()).optional(),
  deprecations: z.array(RenovateScanDeprecationSchema).optional(),
  exclusions: z.array(RenovateScanExclusionSchema).optional(),
});
export type RenovateRankingSnapshot = z.infer<
  typeof RenovateRankingSnapshotSchema
>;

export const RenovateInventoryStatusSchema = z.literal([
  401, 403, 404, 408, 429, 500, 502, 503, 504,
]);

export const RenovateInventoryFailureSchema = z.object({
  kind: z.enum([
    "no-repository",
    "multiple-repositories",
    "no-package-files",
    "no-dependencies",
  ]),
  repositoryCount: z.int().nonnegative(),
  packageFileCount: z.int().nonnegative(),
  problemCount: z.int().nonnegative(),
  httpStatuses: z.array(RenovateInventoryStatusSchema),
});
export type RenovateInventoryFailure = z.infer<
  typeof RenovateInventoryFailureSchema
>;

export const RenovateScanAttemptSchema = z.object({
  startedAt: z.iso.datetime(),
  finishedAt: z.iso.datetime(),
  status: z.enum(["succeeded", "failed"]),
  baseSha: CommitShaSchema.optional(),
  reason: z.string().optional(),
  inventoryFailure: RenovateInventoryFailureSchema.optional(),
});
export type RenovateScanAttempt = z.infer<typeof RenovateScanAttemptSchema>;

export const RenovateDispositionSchema = z.object({
  status: z.enum([
    "queued",
    "blocked",
    "published",
    "merged",
    "closed",
    "landed",
  ]),
  reason: z.string().min(1),
  updatedAt: z.iso.datetime(),
  prUrl: z.url({ protocol: /^https$/u }).optional(),
  revisedEffort: z.literal("l").optional(),
});
export type RenovateDisposition = z.infer<typeof RenovateDispositionSchema>;

export const RenovateRankedQueueSchema = z.object({
  snapshot: RenovateRankingSnapshotSchema,
  dispositions: z.record(z.string(), RenovateDispositionSchema),
  latestAttempt: RenovateScanAttemptSchema.optional(),
});
export type RenovateRankedQueue = z.infer<typeof RenovateRankedQueueSchema>;

export function requiredReleaseAgeMs(
  update: Pick<RankedRenovateUpdate, "securityAdvisory">,
): number {
  switch (update.securityAdvisory?.maxSeverity) {
    case "CRITICAL":
      return RENOVATE_SECURITY_CRITICAL_MIN_RELEASE_AGE_MS;
    case "HIGH":
      return RENOVATE_SECURITY_HIGH_MIN_RELEASE_AGE_MS;
    case "MEDIUM":
    case "LOW":
    case undefined:
      return RENOVATE_MIN_RELEASE_AGE_MS;
  }
}

export function isRenovateUpdateEligible(
  update: RankedRenovateUpdate,
  now: number,
): boolean {
  return (
    update.needed &&
    effort.indexOf(update.effort) <= effort.indexOf("m") &&
    update.blockers.length === 0 &&
    update.bake.state === "ready" &&
    update.bake.latestReleaseAt !== undefined &&
    update.bake.eligibleAt !== null &&
    Date.parse(update.bake.eligibleAt) >=
      Date.parse(update.bake.latestReleaseAt) + requiredReleaseAgeMs(update) &&
    Date.parse(update.bake.eligibleAt) <= now
  );
}

export function compareRankedRenovateUpdates(
  left: RankedRenovateUpdate,
  right: RankedRenovateUpdate,
): number {
  const leftEligible =
    left.bake.eligibleAt === null
      ? Number.MIN_SAFE_INTEGER
      : Date.parse(left.bake.eligibleAt);
  const rightEligible =
    right.bake.eligibleAt === null
      ? Number.MIN_SAFE_INTEGER
      : Date.parse(right.bake.eligibleAt);
  return (
    urgency.indexOf(left.urgency) - urgency.indexOf(right.urgency) ||
    effort.indexOf(left.effort) - effort.indexOf(right.effort) ||
    leftEligible - rightEligible ||
    left.id.localeCompare(right.id)
  );
}

export type RenovateUpdateOption = {
  readonly target: RenovateTarget;
  readonly candidate: RankedRenovateUpdate;
  readonly manual: boolean;
};

export type RenovateUpdateGroup = {
  readonly id: string;
  readonly name: string;
  readonly ecosystem: string;
  readonly alternatives: readonly RenovateUpdateOption[];
  readonly selected?: RenovateUpdateOption;
};

export function renovateTargetFromVersion(
  target: RenovateTarget,
): string | null {
  const { currentValue } = target;
  const normalizedPin = currentValue
    ?.split("@")[0]
    ?.trim()
    .replace(/^version-/iu, "")
    .replace(/^corretto-/iu, "")
    .replace(/-nonroot$/iu, "")
    .replace(/^v(?=\d)/iu, "");
  return (
    target.installedVersion ??
    target.currentVersion ??
    (normalizedPin === "" || normalizedPin === "latest"
      ? null
      : (normalizedPin ?? null))
  );
}

export function renovateTargetToVersion(target: RenovateTarget): string {
  return target.targetVersion ?? target.targetValue;
}

export function renovateEnrichmentMatchesTarget(
  enrichment: {
    readonly packageName: string;
    readonly currentVersion?: string | null | undefined;
    readonly targetVersion?: string | null | undefined;
    readonly currentDigest?: string | null | undefined;
    readonly targetDigest?: string | null | undefined;
    readonly sourceKey?: string | undefined;
    readonly delta?:
      | {
          readonly effectiveFromVersion: string | null;
          readonly targetVersion: string;
        }
      | undefined;
  },
  target: RenovateTarget,
): boolean {
  return (
    enrichment.packageName === target.packageName &&
    (enrichment.sourceKey === undefined ||
      enrichment.sourceKey === renovateTargetSourceKey(target)) &&
    (enrichment.currentVersion ??
      enrichment.delta?.effectiveFromVersion ??
      null) === renovateTargetFromVersion(target) &&
    (enrichment.targetVersion ?? enrichment.delta?.targetVersion) ===
      renovateTargetToVersion(target) &&
    (enrichment.currentDigest ?? null) === target.currentDigest &&
    (enrichment.targetDigest ?? null) === target.digest
  );
}

// Dotted numeric tags with a common suffix can be ordered within one track.
// Ref hashes, opaque versions, and build variants retain exact endpoints.
function versionParts(
  version: string,
): { numbers: number[]; variant: string } | undefined {
  const match = /^v?(\d+(?:\.\d+){1,3})([-+][\w.+-]+)?$/u.exec(version);
  if (match?.[1] === undefined) return undefined;
  const numbers = match[1].split(".").map(Number);
  return numbers.every((number) => Number.isSafeInteger(number))
    ? { numbers, variant: match[2] ?? "" }
    : undefined;
}

export function renovateTargetSourceKey(target: RenovateTarget): string {
  return JSON.stringify([
    target.datasource ?? target.manager,
    target.packageName,
    target.lookupName ?? target.packageName,
    target.registryUrl,
    target.sourceUrl,
    target.changelogUrl,
    target.versioning,
  ]);
}

function groupId(target: RenovateTarget): string {
  const from = renovateTargetFromVersion(target);
  const to = renovateTargetToVersion(target);
  const version = target.targetVersion === null ? undefined : versionParts(to);
  const distinctEndpoint =
    from === null ||
    version === undefined ||
    target.updateType === "digest" ||
    target.updateType === "pin" ||
    target.updateType === "replacement" ||
    from === to;
  return JSON.stringify([
    renovateTargetSourceKey(target),
    from,
    target.currentDigest,
    distinctEndpoint ? [to, target.digest, target.updateType] : version.variant,
    from === null && target.currentDigest === null ? target.filePath : null,
  ]);
}

function compareOptions(
  left: RenovateUpdateOption,
  right: RenovateUpdateOption,
): number {
  const a = versionParts(renovateTargetToVersion(left.target))?.numbers ?? [];
  const b = versionParts(renovateTargetToVersion(right.target))?.numbers ?? [];
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const order = (b[i] ?? 0) - (a[i] ?? 0);
    if (order !== 0) return order;
  }
  return (
    compareRankedRenovateUpdates(left.candidate, right.candidate) ||
    left.target.filePath.localeCompare(right.target.filePath)
  );
}

function isVerifiedOption(
  { candidate, target }: RenovateUpdateOption,
  now: number,
): boolean {
  const { bake, blockers, manualBlockers = [] } = candidate;
  return (
    (target.targetVersion !== null || target.digest !== null) &&
    (renovateTargetFromVersion(target) !== null ||
      target.currentDigest !== null) &&
    blockers.every((blocker) => manualBlockers.includes(blocker)) &&
    bake.state === "ready" &&
    bake.latestReleaseAt !== undefined &&
    bake.eligibleAt !== null &&
    Date.parse(bake.eligibleAt) >=
      Date.parse(bake.latestReleaseAt) + requiredReleaseAgeMs(candidate) &&
    Date.parse(bake.eligibleAt) <= now
  );
}

export function groupRenovateUpdates(
  snapshot: RenovateRankingSnapshot,
  now: number,
): RenovateUpdateGroup[] {
  const grouped = new Map<string, RenovateUpdateOption[]>();
  for (const candidate of snapshot.candidates) {
    for (const target of candidate.targets) {
      const id = groupId(target);
      const options = grouped.get(id) ?? [];
      options.push({
        target,
        candidate,
        manual:
          (candidate.manualBlockers?.length ?? 0) > 0 ||
          effort.indexOf(candidate.effort) > effort.indexOf("m"),
      });
      grouped.set(id, options);
    }
  }
  return [...grouped].flatMap(([id, options]) => {
    const alternatives = options.sort(compareOptions);
    const first = alternatives[0];
    if (first === undefined) return [];
    const selected = alternatives.find((option) =>
      isVerifiedOption(option, now),
    );
    return [
      {
        id,
        name: first.target.packageName,
        ecosystem: first.target.datasource ?? first.target.manager,
        alternatives,
        ...(selected === undefined ? {} : { selected }),
      },
    ];
  });
}
