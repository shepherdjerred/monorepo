import type { AgentRecord, LinkWithAgent } from "./registry-contract.ts";
import {
  DEFAULT_IDLE_STALE_HOURS,
  DEFAULT_MONOREPO_SLUG,
  OpenPullRequestInputSchema,
  PrOwnershipExemptionConfigSchema,
  type MergeQueueBatch,
  type MergeQueueBatchInput,
  type OpenPullRequest,
  type OpenPullRequestInput,
  type OwnershipAgentSummary,
  type PrOwnershipCounts,
  type PrOwnershipEntry,
  type PrOwnershipExemptionConfig,
  type PrOwnershipReport,
  type PrOwnershipState,
  type PullRequestOwnershipLink,
  type WorktreeBranchInput,
} from "./pr-ownership-contract.ts";
import { buildMergedSummaryClusters } from "./pr-ownership-clusters.ts";
import {
  indexActiveMergeBatches,
  indexLiveWorktreeBranches,
  resolveClaimedOwner,
  type BranchOwner,
  type ClaimCandidate,
  type ClusterLookup,
} from "./pr-ownership-index.ts";

const STATE_SORT_ORDER: Readonly<Record<PrOwnershipState, number>> = {
  orphan: 0,
  queue_autopilot: 1,
  owner_blocked: 2,
  active: 3,
  exempt: 4,
};

function matchExemption(
  pr: OpenPullRequest,
  config: ReturnType<typeof PrOwnershipExemptionConfigSchema.parse>,
): string | null {
  for (const prefix of config.branchPrefixes) {
    if (pr.branch.startsWith(prefix)) return `branch:${prefix}*`;
  }
  const exemptLabels = new Set(
    config.labels.map((label) => label.trim().toLowerCase()),
  );
  for (const label of pr.labels) {
    if (exemptLabels.has(label.trim().toLowerCase())) return `label:${label}`;
  }
  return null;
}

function isPrNeedingAttention(
  pr: OpenPullRequest,
  batch: MergeQueueBatch | null,
): boolean {
  const mergeable = pr.mergeable?.toUpperCase() ?? "";
  const checks = pr.checks?.toUpperCase() ?? "";
  return (
    mergeable === "CONFLICTING" ||
    mergeable === "DIRTY" ||
    checks === "FAILING" ||
    checks === "FAILURE" ||
    checks === "ERROR" ||
    batch?.needsAction === true ||
    batch?.state === "needs-action"
  );
}

function isIdleStale(
  root: OwnershipAgentSummary,
  now: Date,
  idleStaleHours: number,
): boolean {
  const ts = Date.parse(root.lastHeartbeatAt);
  return (
    Number.isFinite(ts) && now.getTime() - ts >= idleStaleHours * 3_600_000
  );
}

function buildExemptEntry(
  pr: OpenPullRequest,
  refId: string,
  mergeBatch: MergeQueueBatch | null,
  exemptReason: string,
): PrOwnershipEntry {
  return {
    pr,
    refId,
    state: "exempt",
    confidence: "none",
    owner: null,
    root: null,
    link: null,
    mergeBatch,
    reason: `Exempt (${exemptReason})`,
    exemptReason,
    actionUrgent: false,
  };
}

function classifyOwnedEntry(params: {
  readonly pr: OpenPullRequest;
  readonly refId: string;
  readonly owner: OwnershipAgentSummary;
  readonly root: OwnershipAgentSummary;
  readonly claimed: ClaimCandidate | null;
  readonly mergeBatch: MergeQueueBatch | null;
  readonly now: Date;
  readonly idleStaleHours: number;
}): PrOwnershipEntry {
  const { pr, refId, owner, root, claimed, mergeBatch, now, idleStaleHours } =
    params;
  const confidence = claimed === null ? "inferred" : "claimed";
  const needsAttention = isPrNeedingAttention(pr, mergeBatch);
  const base = {
    pr,
    refId,
    confidence,
    owner,
    root,
    link: claimed?.link ?? null,
    mergeBatch,
    exemptReason: null,
  } as const;

  if (root.status === "blocked") {
    return {
      ...base,
      state: "owner_blocked",
      reason: "Owning Herdr agent is blocked",
      actionUrgent: needsAttention,
    };
  }
  if (
    needsAttention &&
    root.status === "idle" &&
    isIdleStale(root, now, idleStaleHours)
  ) {
    return {
      ...base,
      state: "owner_blocked",
      reason: "Owning Herdr agent idle while PR needs attention",
      actionUrgent: true,
    };
  }
  return {
    ...base,
    state: "active",
    reason:
      claimed === null
        ? "Inferred from live worktree branch"
        : `Owned by live agent (${claimed.link.role})`,
    actionUrgent: mergeBatch?.needsAction === true,
  };
}

function classifyUnownedEntry(
  pr: OpenPullRequest,
  refId: string,
  mergeBatch: MergeQueueBatch | null,
): PrOwnershipEntry {
  const base = {
    pr,
    refId,
    confidence: "none" as const,
    owner: null,
    root: null,
    link: null,
    mergeBatch,
    exemptReason: null,
  };
  if (mergeBatch !== null) {
    const urgent =
      mergeBatch.needsAction || mergeBatch.state === "needs-action";
    return {
      ...base,
      state: "queue_autopilot",
      reason: urgent
        ? `Queued in ${mergeBatch.id} (needs action) with no live Herdr owner`
        : `Queued in ${mergeBatch.id} with no live Herdr owner`,
      actionUrgent: urgent,
    };
  }
  return {
    ...base,
    state: "orphan",
    reason: "No live Herdr owner",
    actionUrgent: true,
  };
}

type ClassifyContext = {
  readonly links: readonly PullRequestOwnershipLink[];
  readonly clusters: ClusterLookup;
  readonly batchesByPr: ReadonlyMap<number, MergeQueueBatch>;
  readonly branches: ReadonlyMap<string, BranchOwner>;
  readonly exemptions: ReturnType<
    typeof PrOwnershipExemptionConfigSchema.parse
  >;
  readonly now: Date;
  readonly idleStaleHours: number;
};

function resolveEffectiveOwner(
  refId: string,
  repo: string,
  branch: string,
  ctx: ClassifyContext,
): {
  readonly claimed: ClaimCandidate | null;
  readonly owner: OwnershipAgentSummary | null;
  readonly root: OwnershipAgentSummary | null;
} {
  const claimed = resolveClaimedOwner(refId, ctx.links, ctx.clusters);
  if (claimed !== null) {
    return { claimed, owner: claimed.owner, root: claimed.root };
  }
  const inferred =
    repo === DEFAULT_MONOREPO_SLUG ? (ctx.branches.get(branch) ?? null) : null;
  return {
    claimed: null,
    owner: inferred?.owner ?? null,
    root: inferred?.root ?? null,
  };
}

function classifySinglePr(
  rawPr: OpenPullRequestInput,
  ctx: ClassifyContext,
): PrOwnershipEntry {
  const pr = OpenPullRequestInputSchema.parse(rawPr);
  const repo = pr.repo.toLowerCase();
  const refId = `${repo}#${String(pr.number)}`;
  const mergeBatch =
    repo === DEFAULT_MONOREPO_SLUG
      ? (ctx.batchesByPr.get(pr.number) ?? null)
      : null;
  const exemptReason = matchExemption(pr, ctx.exemptions);
  if (exemptReason !== null) {
    return buildExemptEntry(pr, refId, mergeBatch, exemptReason);
  }
  const resolved = resolveEffectiveOwner(refId, repo, pr.branch, ctx);
  if (resolved.owner !== null && resolved.root !== null) {
    return classifyOwnedEntry({
      pr,
      refId,
      owner: resolved.owner,
      root: resolved.root,
      claimed: resolved.claimed,
      mergeBatch,
      now: ctx.now,
      idleStaleHours: ctx.idleStaleHours,
    });
  }
  return classifyUnownedEntry(pr, refId, mergeBatch);
}

function compareEntries(
  left: PrOwnershipEntry,
  right: PrOwnershipEntry,
): number {
  const stateDiff =
    STATE_SORT_ORDER[left.state] - STATE_SORT_ORDER[right.state];
  if (stateDiff !== 0) return stateDiff;
  if (left.actionUrgent !== right.actionUrgent) {
    return left.actionUrgent ? -1 : 1;
  }
  return right.pr.number - left.pr.number;
}

export function classifyPullRequestOwnership(input: {
  readonly openPrs: readonly OpenPullRequestInput[];
  readonly links: readonly PullRequestOwnershipLink[];
  readonly agents: readonly OwnershipAgentSummary[];
  readonly mergeBatches?: readonly MergeQueueBatchInput[] | undefined;
  readonly worktrees?: readonly WorktreeBranchInput[] | undefined;
  readonly exemptions?: PrOwnershipExemptionConfig | undefined;
  readonly now?: Date | undefined;
  readonly idleStaleHours?: number | undefined;
}): PrOwnershipReport {
  const exemptions = PrOwnershipExemptionConfigSchema.parse(
    input.exemptions ?? {},
  );
  const now = input.now ?? new Date();
  const idleStaleHours = input.idleStaleHours ?? DEFAULT_IDLE_STALE_HOURS;
  const clusters = buildMergedSummaryClusters(input.agents);
  const batchesByPr = indexActiveMergeBatches(input.mergeBatches ?? []);
  const branches = indexLiveWorktreeBranches(
    input.agents,
    input.worktrees ?? [],
    clusters,
  );
  const ctx: ClassifyContext = {
    links: input.links,
    clusters,
    batchesByPr,
    branches,
    exemptions,
    now,
    idleStaleHours,
  };
  const items = input.openPrs
    .map((rawPr) => classifySinglePr(rawPr, ctx))
    .toSorted((a, b) => compareEntries(a, b));

  const counts: PrOwnershipCounts = {
    total: items.length,
    orphan: 0,
    queue_autopilot: 0,
    owner_blocked: 0,
    active: 0,
    exempt: 0,
  };
  for (const item of items) counts[item.state] += 1;
  return { items, counts };
}

export function toOwnershipAgentSummary(
  agent: AgentRecord,
): OwnershipAgentSummary {
  const metaBranch =
    typeof agent.metadata["branch"] === "string"
      ? agent.metadata["branch"]
      : null;
  return {
    key: agent.key,
    parentKey: agent.parentKey,
    status: agent.status,
    harness: agent.harness,
    machineId: agent.machineId,
    hostname: agent.hostname,
    launchId: agent.launchId,
    herdrCoreId: agent.herdrCoreId,
    hcTerminal: agent.hcTerminal,
    hcAddress: agent.hcAddress,
    herdrSpaceName: agent.herdrSpaceName,
    herdrTabName: agent.herdrTabName,
    branch: metaBranch,
    lastHeartbeatAt: agent.lastHeartbeatAt,
  };
}

export function toPullRequestOwnershipLink(
  link: LinkWithAgent,
): PullRequestOwnershipLink {
  return {
    refId: link.refId,
    agentKey: link.agent.key,
    role: link.role,
    status: link.status,
    updatedAt: link.updatedAt,
    url: link.url,
  };
}
