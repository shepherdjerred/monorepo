import type { AgentKey, AgentStatus } from "./schema.ts";
import type { OwnershipAgentSummary } from "./pr-ownership-contract.ts";

export type ClusterableAgent = {
  readonly key: AgentKey;
  readonly parentKey?: string | null | undefined;
  readonly status: AgentStatus;
  readonly launchId?: string | null | undefined;
  readonly herdrCoreId?: string | null | undefined;
  readonly hcTerminal?: string | null | undefined;
  readonly machineId?: string | null | undefined;
  readonly hostname?: string | null | undefined;
  readonly lastHeartbeatAt?: string | undefined;
};

const STATUS_RANK: Readonly<Record<AgentStatus, number>> = {
  active: 0,
  idle: 1,
  blocked: 2,
  stale: 3,
  ended: 4,
};

export function isLiveStatus(status: AgentStatus): boolean {
  return status === "active" || status === "idle" || status === "blocked";
}

function nonEmpty(value: string | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function terminalIdentityKey(agent: ClusterableAgent): string | null {
  const terminal = nonEmpty(agent.hcTerminal);
  if (terminal === null) return null;
  const host =
    nonEmpty(agent.herdrCoreId) ??
    nonEmpty(agent.machineId) ??
    nonEmpty(agent.hostname);
  if (host === null) return null;
  return `${host.toLowerCase()}\u0000${terminal.toLowerCase()}`;
}

function compareLiveness(left: ClusterableAgent, right: ClusterableAgent) {
  const rankDiff = STATUS_RANK[left.status] - STATUS_RANK[right.status];
  if (rankDiff !== 0) return rankDiff;
  const timeDiff = (right.lastHeartbeatAt ?? "").localeCompare(
    left.lastHeartbeatAt ?? "",
  );
  return timeDiff === 0 ? left.key.localeCompare(right.key) : timeDiff;
}

class UnionFind {
  readonly #parent = new Map<string, string>();

  add(item: string): void {
    if (!this.#parent.has(item)) this.#parent.set(item, item);
  }

  rootOf(item: string): string {
    let root = item;
    let next = this.#parent.get(root);
    while (next !== undefined && next !== root) {
      root = next;
      next = this.#parent.get(root);
    }
    let current = item;
    while (current !== root) {
      const parent = this.#parent.get(current);
      if (parent === undefined) break;
      this.#parent.set(current, root);
      current = parent;
    }
    return root;
  }

  union(left: string, right: string): void {
    const lr = this.rootOf(left);
    const rr = this.rootOf(right);
    if (lr !== rr) this.#parent.set(rr, lr);
  }
}

function unionTerminalGroup(
  uf: UnionFind,
  group: readonly ClusterableAgent[],
): void {
  const launchGroups = new Map<string, AgentKey>();
  const launchless: AgentKey[] = [];
  for (const agent of group) {
    const lid = nonEmpty(agent.launchId);
    if (lid === null) {
      launchless.push(agent.key);
      continue;
    }
    const existing = launchGroups.get(lid);
    if (existing === undefined) launchGroups.set(lid, agent.key);
    else uf.union(existing, agent.key);
  }
  const anchor =
    launchGroups.size === 1
      ? [...launchGroups.values()][0]
      : launchGroups.size === 0
        ? launchless[0]
        : undefined;
  if (anchor === undefined) return;
  for (const key of launchless) uf.union(anchor, key);
}

function unionByLiveTerminal(
  uf: UnionFind,
  agents: readonly ClusterableAgent[],
): void {
  const byTerminal = new Map<string, ClusterableAgent[]>();
  for (const agent of agents) {
    if (!isLiveStatus(agent.status)) continue;
    const token = terminalIdentityKey(agent);
    if (token === null) continue;
    const bucket = byTerminal.get(token);
    if (bucket === undefined) byTerminal.set(token, [agent]);
    else bucket.push(agent);
  }
  for (const group of byTerminal.values()) {
    unionTerminalGroup(uf, group);
  }
}

function firstValue<T>(
  ordered: readonly T[],
  read: (item: T) => string | null,
): string | null {
  for (const item of ordered) {
    const val = nonEmpty(read(item));
    if (val !== null) return val;
  }
  return null;
}

function mergeSummaryCluster(
  members: readonly OwnershipAgentSummary[],
): OwnershipAgentSummary {
  const ordered = [...members].toSorted((a, b) => compareLiveness(a, b));
  const primary = ordered[0];
  if (primary === undefined) {
    throw new Error("Cannot merge an empty agent cluster");
  }
  // Prefer a canonical UUID/session key when one exists in the cluster, while
  // preserving the freshest live status and Herdr location from any member.
  const newestHeartbeat = ordered.reduce(
    (best, item) =>
      item.lastHeartbeatAt.localeCompare(best) > 0
        ? item.lastHeartbeatAt
        : best,
    primary.lastHeartbeatAt,
  );
  return {
    key: primary.key,
    parentKey: firstValue(ordered, (a) => a.parentKey),
    status: primary.status,
    harness: firstValue(ordered, (a) => a.harness),
    machineId: firstValue(ordered, (a) => a.machineId),
    hostname: firstValue(ordered, (a) => a.hostname),
    launchId: firstValue(ordered, (a) => a.launchId),
    herdrCoreId: firstValue(ordered, (a) => a.herdrCoreId),
    hcTerminal: firstValue(ordered, (a) => a.hcTerminal),
    hcAddress: firstValue(ordered, (a) => a.hcAddress),
    herdrSpaceName: firstValue(ordered, (a) => a.herdrSpaceName),
    herdrTabName: firstValue(ordered, (a) => a.herdrTabName),
    branch: firstValue(ordered, (a) => a.branch),
    lastHeartbeatAt: newestHeartbeat,
  };
}

export type AgentClusterIndex<T extends ClusterableAgent> = {
  readonly clusterIdOf: (key: AgentKey) => string;
  readonly membersOf: (key: AgentKey) => readonly T[];
  readonly primaryOf: (key: AgentKey) => T | null;
  readonly rootClusterIdOf: (key: AgentKey) => string;
  readonly rootPrimaryOf: (key: AgentKey) => T | null;
  readonly isClusterLive: (key: AgentKey) => boolean;
};

/**
 * Unifies split agent rows that share a `launchId` or a live
 * `(herdrCoreId, hcTerminal)` pair (e.g. Antigravity's CLI UUID row and
 * `agent-reporter`'s terminal row) so liveness and ownership never diverge.
 */
export function buildAgentClusterIndex<T extends ClusterableAgent>(
  agents: readonly T[],
): AgentClusterIndex<T> {
  const uf = new UnionFind();
  const byKey = new Map<string, T>();
  for (const agent of agents) {
    uf.add(agent.key);
    byKey.set(agent.key, agent);
  }
  // `launchId` is unique per launched process, so unify across all statuses.
  const seenLaunch = new Map<string, AgentKey>();
  for (const agent of agents) {
    const lid = nonEmpty(agent.launchId);
    if (lid === null) continue;
    const existing = seenLaunch.get(lid);
    if (existing === undefined) seenLaunch.set(lid, agent.key);
    else uf.union(existing, agent.key);
  }
  // `(herdrCoreId, hcTerminal)` only unifies live rows whose launchIds are
  // compatible, preventing reused terminal IDs across distinct launches from
  // hiding orphaned or stale-owner PRs.
  unionByLiveTerminal(uf, agents);

  const grouped = new Map<string, T[]>();
  for (const agent of agents) {
    const cid = uf.rootOf(agent.key);
    const bucket = grouped.get(cid);
    if (bucket === undefined) grouped.set(cid, [agent]);
    else bucket.push(agent);
  }
  const primaryByCluster = new Map<string, T>();
  for (const [cid, members] of grouped) {
    const sorted = [...members].toSorted((a, b) => compareLiveness(a, b));
    const first = sorted[0];
    if (first !== undefined) primaryByCluster.set(cid, first);
    grouped.set(cid, sorted);
  }

  const clusterIdOf = (key: AgentKey): string =>
    byKey.has(key) ? uf.rootOf(key) : key;

  const parentClusterOf = (cid: string): string | null => {
    const members = grouped.get(cid);
    if (members === undefined) return null;
    for (const member of members) {
      const parent = nonEmpty(member.parentKey);
      if (parent !== null && byKey.has(parent)) {
        const parentCid = uf.rootOf(parent);
        if (parentCid !== cid) return parentCid;
      }
    }
    return null;
  };

  const rootClusterIdOf = (key: AgentKey): string => {
    const seen = new Set<string>();
    let current = clusterIdOf(key);
    while (!seen.has(current)) {
      seen.add(current);
      const parent = parentClusterOf(current);
      if (parent === null) return current;
      current = parent;
    }
    return clusterIdOf(key);
  };

  return {
    clusterIdOf,
    membersOf: (key) => grouped.get(clusterIdOf(key)) ?? [],
    primaryOf: (key) => primaryByCluster.get(clusterIdOf(key)) ?? null,
    rootClusterIdOf,
    rootPrimaryOf: (key) => primaryByCluster.get(rootClusterIdOf(key)) ?? null,
    isClusterLive: (key) => {
      const root = primaryByCluster.get(rootClusterIdOf(key));
      return root !== undefined && isLiveStatus(root.status);
    },
  };
}

export function buildMergedSummaryClusters(
  agents: readonly OwnershipAgentSummary[],
): {
  readonly index: AgentClusterIndex<OwnershipAgentSummary>;
  readonly mergedOf: (key: AgentKey) => OwnershipAgentSummary | null;
  readonly mergedRootOf: (key: AgentKey) => OwnershipAgentSummary | null;
} {
  const index = buildAgentClusterIndex(agents);
  const cache = new Map<string, OwnershipAgentSummary>();
  const mergedByCluster = (cid: string, key: AgentKey) => {
    const existing = cache.get(cid);
    if (existing !== undefined) return existing;
    const members = index.membersOf(key);
    if (members.length === 0) return null;
    const merged = mergeSummaryCluster(members);
    cache.set(cid, merged);
    return merged;
  };
  return {
    index,
    mergedOf: (key) => mergedByCluster(index.clusterIdOf(key), key),
    mergedRootOf: (key) => {
      const rootPrimary = index.rootPrimaryOf(key);
      return rootPrimary === null
        ? null
        : mergedByCluster(index.rootClusterIdOf(key), rootPrimary.key);
    },
  };
}
