import { buildAgentClusterIndex } from "@shepherdjerred/agent-identity/pr-ownership-clusters";
import {
  OwnershipLinkKindSchema,
  type AgentKey,
  type AgentLink,
  type AgentOrphansOutput,
  type AgentOwnership,
  type AgentOwnershipLink,
  type AgentRecord,
  type AgentStatus,
  type AgentWorktree,
  type OrphanKind,
  type PrOrphan,
  type WorktreeOrphan,
} from "#shared/contract.ts";
import { compareAgentLiveness, isLiveAgentStatus } from "#domain/staleness.ts";

/**
 * Ownership and orphan selection for the Central Agent Registry.
 *
 * A root is the agent reached by walking `parentKey` until it is null, the
 * parent row is missing, or a cycle would repeat an agent. Live statuses are
 * `active`, `idle`, and `blocked`. An active worktree place (`machineId` +
 * path) is an orphan only when no active row at that place belongs to a live
 * root, so a stopped child does not orphan a checkout its root still owns.
 */

export type GraphAgent = {
  readonly key: AgentKey;
  readonly parentKey: string | null;
  readonly status: AgentStatus;
  readonly launchId?: string | null | undefined;
  readonly herdrCoreId?: string | null | undefined;
  readonly hcTerminal?: string | null | undefined;
  readonly machineId?: string | null | undefined;
  readonly hostname?: string | null | undefined;
  readonly lastHeartbeatAt?: string | undefined;
};

export type WorktreeOwnershipRow = {
  readonly path: string;
  readonly hostname: string;
  readonly machineId: string | null;
  readonly agentKey: AgentKey;
  readonly lastSeenAt: string;
  readonly status: "active" | "removed";
};

export type PullRequestLinkRow = {
  readonly kind: string;
  readonly refId: string;
  readonly title: string | null;
  readonly url: string | null;
  readonly status: string | null;
  readonly agentKey: AgentKey;
  readonly updatedAt: string;
};

function parentKeyOf(
  graph: ReadonlyMap<string, GraphAgent>,
  key: string,
): string | null {
  const parent = graph.get(key)?.parentKey;
  if (parent === undefined || parent === null || parent.length === 0) {
    return null;
  }
  return graph.has(parent) ? parent : null;
}

/** Furthest ancestor of `startKey`. A cycle resolves to `startKey` so the walk stops. */
export function resolveRootKey(
  startKey: string,
  graph: ReadonlyMap<string, GraphAgent>,
): string {
  const seen = new Set<string>();
  let current = startKey;
  while (!seen.has(current)) {
    seen.add(current);
    const parent = parentKeyOf(graph, current);
    if (parent === null) return current;
    current = parent;
  }
  return startKey;
}

/** `startKey` plus every agent reached by following `parentKey` downward. */
export function subtreeKeys(
  startKey: string,
  graph: ReadonlyMap<string, GraphAgent>,
): Set<string> {
  const children = new Map<string, string[]>();
  for (const agent of graph.values()) {
    const parent = agent.parentKey;
    if (parent === null || parent.length === 0) continue;
    const existing = children.get(parent);
    if (existing === undefined) children.set(parent, [agent.key]);
    else existing.push(agent.key);
  }
  const collected = new Set<string>();
  const pending = [startKey];
  while (pending.length > 0) {
    const key = pending.pop();
    if (key === undefined || collected.has(key)) continue;
    collected.add(key);
    const next = children.get(key);
    if (next !== undefined) pending.push(...next);
  }
  return collected;
}

export function graphFromAgents(
  agents: readonly GraphAgent[],
): Map<string, GraphAgent> {
  return new Map(agents.map((agent) => [agent.key, agent]));
}

function rootAgent(
  graph: ReadonlyMap<string, GraphAgent>,
  key: AgentKey,
): GraphAgent {
  const root = graph.get(resolveRootKey(key, graph));
  if (root === undefined) {
    throw new Error(`Agent root missing from registry: ${key}`);
  }
  return root;
}

function placeKey(machineId: string | null, path: string): string {
  return `${machineId ?? ""}\u0000${path}`;
}

function compareWorktreeRecency(
  left: WorktreeOwnershipRow,
  right: WorktreeOwnershipRow,
): number {
  const byTime = right.lastSeenAt.localeCompare(left.lastSeenAt);
  if (byTime !== 0) return byTime;
  const byPath = left.path.localeCompare(right.path);
  if (byPath !== 0) return byPath;
  return left.agentKey.localeCompare(right.agentKey);
}

function compareOwnershipWorktrees(
  left: AgentWorktree & { readonly agentKey: AgentKey },
  right: AgentWorktree & { readonly agentKey: AgentKey },
): number {
  const byTime = right.lastSeenAt.localeCompare(left.lastSeenAt);
  if (byTime !== 0) return byTime;
  const byPath = left.path.localeCompare(right.path);
  return byPath === 0 ? left.agentKey.localeCompare(right.agentKey) : byPath;
}

function compareOwnershipLinks(
  left: AgentOwnershipLink,
  right: AgentOwnershipLink,
): number {
  const byTime = right.updatedAt.localeCompare(left.updatedAt);
  if (byTime !== 0) return byTime;
  const byRef = left.refId.localeCompare(right.refId);
  return byRef === 0 ? left.agentKey.localeCompare(right.agentKey) : byRef;
}

function ownershipLinks(
  links: readonly (AgentLink & { readonly agentKey: AgentKey })[],
  subtree: ReadonlySet<string>,
): AgentOwnershipLink[] {
  const selected: AgentOwnershipLink[] = [];
  for (const link of links) {
    const kind = OwnershipLinkKindSchema.safeParse(link.kind);
    if (!kind.success || !subtree.has(link.agentKey)) continue;
    selected.push({ ...link, kind: kind.data });
  }
  return selected.toSorted(compareOwnershipLinks);
}

export function buildAgentOwnership(input: {
  readonly key: AgentKey;
  readonly agents: readonly AgentRecord[];
  readonly worktrees: readonly (AgentWorktree & {
    readonly agentKey: AgentKey;
  })[];
  readonly links: readonly (AgentLink & { readonly agentKey: AgentKey })[];
}): AgentOwnership | null {
  const records = new Map(input.agents.map((agent) => [agent.key, agent]));
  const agent = records.get(input.key);
  if (agent === undefined) return null;
  const graph = graphFromAgents(input.agents);
  const rootKey = resolveRootKey(input.key, graph);
  const root = records.get(rootKey);
  if (root === undefined) {
    throw new Error(`Ownership root record missing: ${rootKey}`);
  }
  const subtree = subtreeKeys(input.key, graph);
  const children = input.agents
    .filter((candidate) => candidate.parentKey === input.key)
    .toSorted(compareAgentLiveness);
  const worktrees = input.worktrees
    .filter((worktree) => subtree.has(worktree.agentKey))
    .toSorted(compareOwnershipWorktrees);
  return {
    agent,
    root,
    rootLive: isLiveAgentStatus(root.status),
    children,
    worktrees,
    links: ownershipLinks(input.links, subtree),
    usage: null,
    subtreeUsage: null,
  };
}

function coveredPlaces(
  agents: readonly GraphAgent[],
  worktrees: readonly WorktreeOwnershipRow[],
): Set<string> {
  const clusters = buildAgentClusterIndex(agents);
  const covered = new Set<string>();
  for (const row of worktrees) {
    if (row.status !== "active") continue;
    if (!clusters.isClusterLive(row.agentKey)) continue;
    covered.add(placeKey(row.machineId, row.path));
  }
  return covered;
}

export function selectWorktreeOrphans(
  agents: readonly GraphAgent[],
  worktrees: readonly WorktreeOwnershipRow[],
  limit: number,
): WorktreeOrphan[] {
  const graph = graphFromAgents(agents);
  const covered = coveredPlaces(agents, worktrees);
  const chosen = new Map<string, WorktreeOwnershipRow>();
  for (const row of worktrees) {
    if (row.status !== "active") continue;
    const place = placeKey(row.machineId, row.path);
    if (covered.has(place)) continue;
    const existing = chosen.get(place);
    if (existing === undefined || compareWorktreeRecency(row, existing) < 0) {
      chosen.set(place, row);
    }
  }
  return [...chosen.values()]
    .toSorted(compareWorktreeRecency)
    .slice(0, limit)
    .map((row) => {
      const root = rootAgent(graph, row.agentKey);
      return {
        path: row.path,
        hostname: row.hostname,
        machineId: row.machineId,
        agentKey: row.agentKey,
        rootKey: root.key,
        rootStatus: root.status,
      };
    });
}

function newestPresent(
  rows: readonly PullRequestLinkRow[],
  read: (row: PullRequestLinkRow) => string | null,
): string | null {
  const ordered = [...rows].toSorted((left, right) =>
    right.updatedAt.localeCompare(left.updatedAt),
  );
  for (const row of ordered) {
    const value = read(row);
    if (value !== null && value.length > 0) return value;
  }
  return null;
}

function sortedKeys(keys: ReadonlySet<AgentKey>): AgentKey[] {
  return [...keys].toSorted((left, right) => left.localeCompare(right));
}

function collectUnclaimedDeadRows(
  clusters: ReturnType<typeof buildAgentClusterIndex<GraphAgent>>,
  rows: readonly PullRequestLinkRow[],
): PullRequestLinkRow[] | null {
  const byCluster = new Map<string, PullRequestLinkRow[]>();
  for (const row of rows) {
    const cid = clusters.clusterIdOf(row.agentKey);
    const bucket = byCluster.get(cid);
    if (bucket === undefined) byCluster.set(cid, [row]);
    else bucket.push(row);
  }
  const activeRows: PullRequestLinkRow[] = [];
  for (const clusterRows of byCluster.values()) {
    const newest = [...clusterRows].toSorted((a, b) =>
      b.updatedAt.localeCompare(a.updatedAt),
    )[0];
    if (newest === undefined) continue;
    if (newest.status?.trim().toLowerCase() === "released") continue;
    if (clusters.isClusterLive(newest.agentKey)) return null;
    activeRows.push(...clusterRows);
  }
  return activeRows;
}

function prOrphanGroup(
  graph: ReadonlyMap<string, GraphAgent>,
  clusters: ReturnType<typeof buildAgentClusterIndex<GraphAgent>>,
  refId: string,
  rows: readonly PullRequestLinkRow[],
): { readonly updatedAt: string; readonly item: PrOrphan } | null {
  const activeRows = collectUnclaimedDeadRows(clusters, rows);
  if (activeRows === null) return null;

  const agentKeys = new Set<AgentKey>();
  const rootKeys = new Set<AgentKey>();
  let latest = "";
  for (const row of activeRows) {
    const root = rootAgent(graph, row.agentKey);
    if (isLiveAgentStatus(root.status)) return null;
    agentKeys.add(row.agentKey);
    rootKeys.add(root.key);
    if (latest.length === 0 || row.updatedAt.localeCompare(latest) > 0) {
      latest = row.updatedAt;
    }
  }
  if (agentKeys.size === 0) return null;
  return {
    updatedAt: latest,
    item: {
      refId,
      title: newestPresent(activeRows, (row) => row.title),
      url: newestPresent(activeRows, (row) => row.url),
      status: newestPresent(activeRows, (row) => row.status),
      agentKeys: sortedKeys(agentKeys),
      rootKeys: sortedKeys(rootKeys),
    },
  };
}

export function selectPrOrphans(
  agents: readonly GraphAgent[],
  links: readonly PullRequestLinkRow[],
  limit: number,
): PrOrphan[] {
  const graph = graphFromAgents(agents);
  const clusters = buildAgentClusterIndex(agents);
  const groups = new Map<string, PullRequestLinkRow[]>();
  for (const link of links) {
    if (link.kind !== "pr") continue;
    const existing = groups.get(link.refId);
    if (existing === undefined) groups.set(link.refId, [link]);
    else existing.push(link);
  }
  const grouped: {
    readonly updatedAt: string;
    readonly item: PrOrphan;
  }[] = [];
  for (const [refId, rows] of groups) {
    const group = prOrphanGroup(graph, clusters, refId, rows);
    if (group !== null) grouped.push(group);
  }
  return grouped
    .toSorted(
      (left, right) =>
        right.updatedAt.localeCompare(left.updatedAt) ||
        left.item.refId.localeCompare(right.item.refId),
    )
    .slice(0, limit)
    .map((entry) => entry.item);
}

export function listAgentOrphans(input: {
  readonly kind: OrphanKind;
  readonly limit: number;
  readonly agents: readonly GraphAgent[];
  readonly worktrees: readonly WorktreeOwnershipRow[];
  readonly links: readonly PullRequestLinkRow[];
}): AgentOrphansOutput {
  if (input.kind === "worktree") {
    return {
      kind: "worktree",
      items: selectWorktreeOrphans(input.agents, input.worktrees, input.limit),
    };
  }
  return {
    kind: "pr",
    items: selectPrOrphans(input.agents, input.links, input.limit),
  };
}
