import {
  MergeQueueBatchInputSchema,
  type MergeQueueBatch,
  type MergeQueueBatchInput,
  type OwnershipAgentSummary,
  type PullRequestOwnershipLink,
  type WorktreeBranchInput,
  normalizePullRequestRef,
} from "./pr-ownership-contract.ts";
import {
  isLiveStatus,
  type buildMergedSummaryClusters,
} from "./pr-ownership-clusters.ts";

const TERMINAL_BATCH_STATES = new Set(["merged", "landed", "cancelled"]);
const TRUNK_BRANCHES = new Set(["main", "master", "HEAD"]);

export type ClusterLookup = ReturnType<typeof buildMergedSummaryClusters>;

export type ClaimCandidate = {
  readonly clusterId: string;
  readonly owner: OwnershipAgentSummary;
  readonly root: OwnershipAgentSummary;
  readonly link: PullRequestOwnershipLink;
  readonly rank: number;
};

export type BranchOwner = {
  readonly owner: OwnershipAgentSummary;
  readonly root: OwnershipAgentSummary;
};

function roleRank(role: string): number {
  const normalized = role.trim().toLowerCase();
  if (normalized === "owner") return 2;
  if (normalized === "creator") return 1;
  return 0;
}

function isReleasedLink(link: PullRequestOwnershipLink): boolean {
  const status = link.status?.trim().toLowerCase() ?? "";
  const role = link.role.trim().toLowerCase();
  return status === "released" || role === "unclaimed";
}

export function indexActiveMergeBatches(
  rawBatches: readonly MergeQueueBatchInput[],
): Map<number, MergeQueueBatch> {
  const byPr = new Map<number, MergeQueueBatch>();
  for (const raw of rawBatches) {
    const batch = MergeQueueBatchInputSchema.parse(raw);
    if (TERMINAL_BATCH_STATES.has(batch.state.toLowerCase())) continue;
    for (const member of batch.members) {
      const existing = byPr.get(member.pr);
      if (
        existing === undefined ||
        (batch.needsAction && !existing.needsAction)
      ) {
        byPr.set(member.pr, batch);
      }
    }
  }
  return byPr;
}

function pickClusterClaim(
  clusterId: string,
  clusterLinks: readonly PullRequestOwnershipLink[],
  clusters: ClusterLookup,
): ClaimCandidate | null {
  const newestFirst = [...clusterLinks].toSorted((a, b) =>
    b.updatedAt.localeCompare(a.updatedAt),
  );
  const latest = newestFirst[0];
  if (latest === undefined || isReleasedLink(latest)) return null;
  const owner = clusters.mergedOf(latest.agentKey);
  const root = clusters.mergedRootOf(latest.agentKey);
  if (owner === null || root === null || !isLiveStatus(root.status))
    return null;
  let chosen = latest;
  for (const candidate of newestFirst) {
    if (isReleasedLink(candidate)) break;
    if (roleRank(candidate.role) > roleRank(chosen.role)) chosen = candidate;
  }
  return { clusterId, owner, root, link: chosen, rank: roleRank(chosen.role) };
}

function compareClaimCandidates(
  left: ClaimCandidate,
  right: ClaimCandidate,
): number {
  if (left.rank !== right.rank) return right.rank - left.rank;
  const timeDiff = right.link.updatedAt.localeCompare(left.link.updatedAt);
  if (timeDiff !== 0) return timeDiff;
  const leftBlocked = left.root.status === "blocked" ? 1 : 0;
  const rightBlocked = right.root.status === "blocked" ? 1 : 0;
  return leftBlocked - rightBlocked;
}

export function resolveClaimedOwner(
  refId: string,
  links: readonly PullRequestOwnershipLink[],
  clusters: ClusterLookup,
): ClaimCandidate | null {
  const byCluster = new Map<string, PullRequestOwnershipLink[]>();
  for (const link of links) {
    if (normalizePullRequestRef(link.refId)?.refId !== refId) continue;
    const cid = clusters.index.clusterIdOf(link.agentKey);
    const bucket = byCluster.get(cid);
    if (bucket === undefined) byCluster.set(cid, [link]);
    else bucket.push(link);
  }
  const candidates: ClaimCandidate[] = [];
  for (const [clusterId, clusterLinks] of byCluster) {
    const claim = pickClusterClaim(clusterId, clusterLinks, clusters);
    if (claim !== null) candidates.push(claim);
  }
  candidates.sort((a, b) => compareClaimCandidates(a, b));
  return candidates[0] ?? null;
}

function shouldReplaceBranchOwner(
  existing: BranchOwner | undefined,
  candidate: BranchOwner,
): boolean {
  if (existing === undefined) return true;
  if (
    existing.root.status === "blocked" &&
    candidate.root.status !== "blocked"
  ) {
    return true;
  }
  return (
    existing.root.status === candidate.root.status &&
    candidate.root.lastHeartbeatAt.localeCompare(
      existing.root.lastHeartbeatAt,
    ) > 0
  );
}

export function indexLiveWorktreeBranches(
  agents: readonly OwnershipAgentSummary[],
  worktrees: readonly WorktreeBranchInput[],
  clusters: ClusterLookup,
): Map<string, BranchOwner> {
  const byBranch = new Map<string, BranchOwner>();
  const register = (
    branch: string | null,
    agentKey: OwnershipAgentSummary["key"],
  ) => {
    if (branch === null || branch.length === 0 || TRUNK_BRANCHES.has(branch)) {
      return;
    }
    const owner = clusters.mergedOf(agentKey);
    const root = clusters.mergedRootOf(agentKey);
    if (owner === null || root === null || !isLiveStatus(root.status)) return;
    const candidate = { owner, root };
    if (shouldReplaceBranchOwner(byBranch.get(branch), candidate)) {
      byBranch.set(branch, candidate);
    }
  };
  for (const wt of worktrees) {
    if (wt.status === "active") register(wt.branch, wt.agentKey);
  }
  for (const agent of agents) register(agent.branch, agent.key);
  return byBranch;
}
