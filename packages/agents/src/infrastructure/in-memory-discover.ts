import {
  AgentMetadataSchema,
  type AgentPlan,
  type AgentProfile,
  type AgentSnapshot,
  type DiscoverHit,
  type PriorityState,
} from "#shared/contract.ts";
import {
  detectMaterialChanges,
  extractMaterialState,
} from "#domain/snapshot.ts";
import { isLiveAgentStatus } from "#domain/staleness.ts";
import {
  toAgentRecord,
  type InMemorySnapshotState,
  type StoredAgent,
} from "#infrastructure/in-memory-search.ts";
import {
  groupLinksByKind,
  sortAgentsByLiveness,
} from "#infrastructure/repository.ts";

function joinParts(
  parts: readonly (string | null | undefined)[],
  sep: string,
): string {
  return parts
    .flatMap((part) => (part == null || part.length === 0 ? [] : [part]))
    .join(sep);
}

function readBranch(agent: StoredAgent): string | null {
  const parsed = AgentMetadataSchema.safeParse(agent.metadata);
  return parsed.success ? (parsed.data.branch ?? null) : null;
}

export function inMemoryAgentProfile(input: {
  readonly stored: StoredAgent | undefined;
  readonly state: InMemorySnapshotState;
  readonly snapshots: readonly AgentSnapshot[];
  readonly priorityFor: (
    coreId: string,
    terminal: string,
  ) => PriorityState | null;
}): AgentProfile | null {
  const stored = input.stored;
  if (stored === undefined) return null;
  const priority =
    stored.herdrCoreId === null || stored.hcTerminal === null
      ? null
      : input.priorityFor(stored.herdrCoreId, stored.hcTerminal);
  return buildInMemoryAgentProfile({
    stored,
    state: input.state,
    snapshots: input.snapshots,
    priority,
  });
}

export function buildInMemoryAgentProfile(params: {
  readonly stored: StoredAgent;
  readonly state: InMemorySnapshotState;
  readonly snapshots: readonly AgentSnapshot[];
  readonly priority: PriorityState | null;
}): AgentProfile {
  const { stored, state, priority } = params;
  const worktrees = [...state.worktrees.values()]
    .filter((wt) => wt.agentId === stored.id)
    .toSorted((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
  const links = [...state.links.values()]
    .filter((link) => link.agentId === stored.id)
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const plans = [...state.plans.values()]
    .filter((plan) => plan.agentId === stored.id)
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const children = sortAgentsByLiveness(
    [...state.agentsByKey.values()]
      .filter((candidate) => candidate.parentKey === stored.key)
      .map((candidate) => toAgentRecord(candidate)),
  );
  const snapshots = params.snapshots
    .filter((snap) => snap.agentId === stored.id)
    .toSorted((a, b) => b.recordedAt.localeCompare(a.recordedAt));

  return {
    agent: toAgentRecord(stored),
    worktrees,
    links,
    linksByKind: groupLinksByKind(links),
    plans,
    children,
    snapshots,
    priority,
    usage: null,
  };
}

function searchAgentHits(
  state: InMemorySnapshotState,
  needle: string,
  includeHistorical: boolean,
): DiscoverHit[] {
  const hits: DiscoverHit[] = [];
  for (const agent of state.agentsByKey.values()) {
    const live = isLiveAgentStatus(agent.status);
    if (!live && !includeHistorical) continue;
    const branch = readBranch(agent);
    const haystack = joinParts(
      [
        agent.key,
        agent.name,
        agent.hostname,
        agent.harness,
        agent.model,
        branch,
        agent.hcAddress,
      ],
      " ",
    ).toLowerCase();
    if (!haystack.includes(needle)) continue;
    hits.push({
      kind: live ? "active_agent" : "historical_agent",
      id: agent.id,
      title: agent.name,
      subtitle: joinParts([agent.harness, agent.hostname, branch], " · "),
      agentKey: agent.key,
      ref: agent.key,
      url: null,
      excerpt: agent.model ?? agent.status,
      timestamp: agent.lastHeartbeatAt.toISOString(),
      score: live ? 100 : 60,
    });
  }
  return hits;
}

function searchLinkHits(
  state: InMemorySnapshotState,
  needle: string,
  includeHistorical: boolean,
): DiscoverHit[] {
  const hits: DiscoverHit[] = [];
  for (const link of state.links.values()) {
    const agent = state.agentsById.get(link.agentId);
    const hideHistorical =
      !includeHistorical &&
      agent !== undefined &&
      !isLiveAgentStatus(agent.status);
    if (hideHistorical) continue;
    const text = joinParts(
      [link.kind, link.refId, link.title, link.url],
      " ",
    ).toLowerCase();
    if (!text.includes(needle)) continue;
    hits.push({
      kind: "link",
      id: link.id,
      title: link.title ?? `${link.kind} ${link.refId}`,
      subtitle: `${link.kind} · ${link.refId}`,
      agentKey: agent?.key ?? null,
      ref: link.refId,
      url: link.url,
      excerpt: link.status,
      timestamp: link.updatedAt,
      score: link.refId.toLowerCase() === needle ? 95 : 75,
    });
  }
  return hits;
}

function searchWorktreeAndPlanHits(
  state: InMemorySnapshotState,
  needle: string,
): DiscoverHit[] {
  const hits: DiscoverHit[] = [];
  for (const wt of state.worktrees.values()) {
    const text = joinParts(
      [wt.hostname, wt.path, wt.branch, wt.repo],
      " ",
    ).toLowerCase();
    if (!text.includes(needle)) continue;
    hits.push({
      kind: "worktree",
      id: wt.id,
      title: `${wt.hostname}:${wt.path}`,
      subtitle: wt.branch ?? wt.repo,
      agentKey: state.agentsById.get(wt.agentId)?.key ?? null,
      ref: wt.path,
      url: null,
      excerpt: wt.status,
      timestamp: wt.lastSeenAt,
      score: 70,
    });
  }
  for (const plan of state.plans.values()) {
    const text = joinParts(
      [plan.title, plan.sourcePath, plan.sha256],
      " ",
    ).toLowerCase();
    if (!text.includes(needle)) continue;
    hits.push({
      kind: "plan",
      id: plan.id,
      title: plan.title,
      subtitle: plan.sourcePath,
      agentKey: state.agentsById.get(plan.agentId)?.key ?? null,
      ref: plan.id,
      url: plan.artifactUrl,
      excerpt: `${String(plan.bytes)} bytes`,
      timestamp: plan.updatedAt,
      score: 72,
    });
  }
  return hits;
}

export function searchInMemoryEntities(
  state: InMemorySnapshotState,
  options: {
    readonly query: string;
    readonly includeHistorical: boolean;
    readonly limit: number;
  },
): DiscoverHit[] {
  const needle = options.query.toLowerCase();
  const hits = [
    ...searchAgentHits(state, needle, options.includeHistorical),
    ...searchLinkHits(state, needle, options.includeHistorical),
    ...searchWorktreeAndPlanHits(state, needle),
  ];
  return hits
    .toSorted((left, right) =>
      right.score === left.score
        ? (right.timestamp ?? "").localeCompare(left.timestamp ?? "")
        : right.score - left.score,
    )
    .slice(0, options.limit);
}

export function findInMemoryPlanById(
  plans: ReadonlyMap<string, AgentPlan>,
  id: string,
): AgentPlan | null {
  return [...plans.values()].find((plan) => plan.id === id) ?? null;
}

export function findInMemoryPlanByAgentAndPath(
  state: Pick<InMemorySnapshotState, "agentsByKey" | "plans">,
  agentKey: string,
  sourcePath: string,
): AgentPlan | null {
  const id = state.agentsByKey.get(agentKey)?.id;
  return id === undefined
    ? null
    : (state.plans.get(`${id}\u0000${sourcePath}`) ?? null);
}

export function recordInMemorySnapshotIfChanged(
  snapshots: AgentSnapshot[],
  agent: StoredAgent,
  previous: ReturnType<typeof extractMaterialState> | null,
  meta: {
    readonly recordedAt: Date;
    readonly extraPayload?: Readonly<Record<string, unknown>> | undefined;
  },
): boolean {
  const diff = detectMaterialChanges(previous, extractMaterialState(agent));
  if (!diff.changed || diff.eventKind === null) return false;
  snapshots.push({
    id: crypto.randomUUID(),
    agentId: agent.id,
    eventKind: diff.eventKind,
    payload: { changes: diff.changes, ...meta.extraPayload },
    recordedAt: meta.recordedAt.toISOString(),
  });
  return true;
}
