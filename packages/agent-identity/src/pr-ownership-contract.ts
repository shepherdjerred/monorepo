import { z } from "zod";
import { AgentKeySchema, AgentStatusSchema } from "./schema.ts";

export const DEFAULT_MONOREPO_SLUG = "shepherdjerred/monorepo";

export const DEFAULT_EXEMPT_BRANCH_PREFIXES = [
  "release-please--branches--",
] as const;

export const DEFAULT_EXEMPT_LABELS = ["unowned-ok", "poc", "wip-poc"] as const;

export const DEFAULT_IDLE_STALE_HOURS = 6;

export const PR_OWNERSHIP_STATES = [
  "orphan",
  "queue_autopilot",
  "owner_blocked",
  "active",
  "exempt",
] as const;
export const PrOwnershipStateSchema = z.enum(PR_OWNERSHIP_STATES);
export type PrOwnershipState = z.infer<typeof PrOwnershipStateSchema>;

export const PR_OWNERSHIP_CONFIDENCES = [
  "claimed",
  "inferred",
  "none",
] as const;
export const PrOwnershipConfidenceSchema = z.enum(PR_OWNERSHIP_CONFIDENCES);
export type PrOwnershipConfidence = z.infer<typeof PrOwnershipConfidenceSchema>;

export const OpenPullRequestInputSchema = z.object({
  repo: z.string().trim().min(1).default(DEFAULT_MONOREPO_SLUG),
  number: z.number().int().positive(),
  title: z.string(),
  url: z.string(),
  authorLogin: z.string(),
  isBot: z.boolean().default(false),
  draft: z.boolean(),
  branch: z.string(),
  baseRefName: z.string(),
  mergeable: z.string().nullable().default(null),
  checks: z.string().nullable().default(null),
  labels: z.array(z.string()).default([]),
  updatedAt: z.string(),
});
export type OpenPullRequestInput = z.input<typeof OpenPullRequestInputSchema>;
export type OpenPullRequest = z.infer<typeof OpenPullRequestInputSchema>;

export const OwnershipAgentSummarySchema = z.object({
  key: AgentKeySchema,
  parentKey: z.string().nullable().default(null),
  status: AgentStatusSchema,
  harness: z.string().nullable().default(null),
  machineId: z.string().nullable().default(null),
  hostname: z.string().nullable().default(null),
  launchId: z.string().nullable().default(null),
  herdrCoreId: z.string().nullable().default(null),
  hcTerminal: z.string().nullable().default(null),
  hcAddress: z.string().nullable().default(null),
  herdrSpaceName: z.string().nullable().default(null),
  herdrTabName: z.string().nullable().default(null),
  branch: z.string().nullable().default(null),
  lastHeartbeatAt: z.string(),
});
export type OwnershipAgentSummary = z.infer<typeof OwnershipAgentSummarySchema>;

export const PullRequestOwnershipLinkSchema = z.object({
  refId: z.string().trim().min(1),
  agentKey: AgentKeySchema,
  role: z.string().trim().min(1),
  status: z.string().nullable().default(null),
  updatedAt: z.string(),
  url: z.string().nullable().default(null),
});
export type PullRequestOwnershipLink = z.infer<
  typeof PullRequestOwnershipLinkSchema
>;

export const MergeQueueBatchInputSchema = z.object({
  id: z.string().trim().min(1),
  state: z.string().trim().min(1),
  trainId: z.string().nullable().default(null),
  queuePosition: z.number().int().nullable().default(null),
  needsAction: z.boolean().default(false),
  producer: z.string().nullable().default(null),
  reason: z.string().nullable().default(null),
  members: z.array(z.object({ pr: z.number().int().positive() })),
});
export type MergeQueueBatchInput = z.input<typeof MergeQueueBatchInputSchema>;
export type MergeQueueBatch = z.infer<typeof MergeQueueBatchInputSchema>;

export const WorktreeBranchInputSchema = z.object({
  agentKey: AgentKeySchema,
  branch: z.string().nullable(),
  status: z.enum(["active", "removed"]),
});
export type WorktreeBranchInput = z.infer<typeof WorktreeBranchInputSchema>;

export const PrOwnershipExemptionConfigSchema = z.object({
  branchPrefixes: z
    .array(z.string().min(1))
    .default([...DEFAULT_EXEMPT_BRANCH_PREFIXES]),
  labels: z.array(z.string().min(1)).default([...DEFAULT_EXEMPT_LABELS]),
});
export type PrOwnershipExemptionConfig = z.input<
  typeof PrOwnershipExemptionConfigSchema
>;

export const PrOwnershipEntrySchema = z.object({
  pr: OpenPullRequestInputSchema,
  refId: z.string(),
  state: PrOwnershipStateSchema,
  confidence: PrOwnershipConfidenceSchema,
  owner: OwnershipAgentSummarySchema.nullable(),
  root: OwnershipAgentSummarySchema.nullable(),
  link: PullRequestOwnershipLinkSchema.nullable(),
  mergeBatch: MergeQueueBatchInputSchema.nullable(),
  reason: z.string(),
  exemptReason: z.string().nullable(),
  actionUrgent: z.boolean(),
});
export type PrOwnershipEntry = z.infer<typeof PrOwnershipEntrySchema>;

export const PrOwnershipCountsSchema = z.object({
  total: z.number().int().nonnegative(),
  orphan: z.number().int().nonnegative(),
  queue_autopilot: z.number().int().nonnegative(),
  owner_blocked: z.number().int().nonnegative(),
  active: z.number().int().nonnegative(),
  exempt: z.number().int().nonnegative(),
});
export type PrOwnershipCounts = z.infer<typeof PrOwnershipCountsSchema>;

export const PrOwnershipReportSchema = z.object({
  items: z.array(PrOwnershipEntrySchema),
  counts: PrOwnershipCountsSchema,
});
export type PrOwnershipReport = z.infer<typeof PrOwnershipReportSchema>;

export type NormalizedPullRequestRef = {
  readonly repo: string;
  readonly number: number;
  readonly refId: string;
};

const GITHUB_PR_URL_RE =
  /^https?:\/\/github\.com\/([^/\s]+\/[^/\s]+)\/pull\/(\d+)(?:[/?#].*)?$/iu;
const REPO_PR_RE = /^([\w.-]+\/[\w.-]+)#(\d+)$/iu;
// `parseEntityLink` in ops-model reads the same spellings; its test holds both
// to one table.
const SHORT_PR_RE = /^(?:pr(?:\s?#|-)?|#)?(\d+)$/iu;

function parsePositivePrNumber(digits: string | undefined): number | null {
  if (digits === undefined) return null;
  const num = Number(digits);
  return Number.isSafeInteger(num) && num > 0 ? num : null;
}

function makeNormalizedRef(
  repo: string,
  digits: string | undefined,
): NormalizedPullRequestRef | null {
  const number = parsePositivePrNumber(digits);
  if (number === null) return null;
  const lower = repo.trim().toLowerCase();
  return { repo: lower, number, refId: `${lower}#${String(number)}` };
}

export function normalizePullRequestRef(
  raw: string,
  defaultRepo: string = DEFAULT_MONOREPO_SLUG,
): NormalizedPullRequestRef | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const urlMatch = GITHUB_PR_URL_RE.exec(trimmed);
  if (urlMatch?.[1] !== undefined) {
    return makeNormalizedRef(urlMatch[1], urlMatch[2]);
  }
  const repoMatch = REPO_PR_RE.exec(trimmed);
  if (repoMatch?.[1] !== undefined) {
    return makeNormalizedRef(repoMatch[1], repoMatch[2]);
  }
  const shortMatch = SHORT_PR_RE.exec(trimmed);
  return shortMatch === null
    ? null
    : makeNormalizedRef(defaultRepo, shortMatch[1]);
}

/** Candidate stored `refId` values to query when looking up a PR ref. */
export function pullRequestRefCandidates(
  raw: string,
  defaultRepo: string = DEFAULT_MONOREPO_SLUG,
): string[] {
  const trimmed = raw.trim();
  const normalized = normalizePullRequestRef(trimmed, defaultRepo);
  if (normalized === null) return trimmed.length === 0 ? [] : [trimmed];
  const num = String(normalized.number);
  const candidates = new Set<string>([
    normalized.refId,
    trimmed,
    `PR#${num}`,
    `#${num}`,
    num,
  ]);
  return [...candidates];
}
