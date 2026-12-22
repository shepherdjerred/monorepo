import { pullRequestRefCandidates } from "@shepherdjerred/agent-identity/pr-ownership-contract";
import {
  AgentMetadataSchema,
  AgentRecordSchema,
  type AgentKey,
  type AgentLink,
  type AgentLinkCounts,
  type AgentLinkSummary,
  type AgentPlan,
  type AgentRecord,
  type AgentStatus,
  type AgentWorktree,
  type HerdrPriorityLevel,
  type LinksByKindInput,
  type LinksByKindOutput,
  type LinksByRefInput,
  type LinksByRefOutput,
  type LinkWithAgent,
  type ListAgentsInput,
  type ListAgentsOutput,
} from "#shared/contract.ts";
import { isLiveAgentStatus } from "#domain/staleness.ts";
import {
  accumulateLinkKindCount,
  emptyAgentLinkCounts,
  selectTopAgentLinks,
} from "#infrastructure/repository.ts";

export type StoredAgent = {
  id: string;
  key: AgentKey;
  kind: AgentRecord["kind"];
  name: string;
  initiator: AgentRecord["initiator"];
  parentKey: string | null;
  launchId: string | null;
  hostname: string | null;
  machineId: string | null;
  platform: string | null;
  harness: AgentRecord["harness"];
  harnessVersion: string | null;
  executable: string | null;
  model: string | null;
  effort: string | null;
  sessionId: string | null;
  sessionFile: string | null;
  sessionLink: string | null;
  brimSessionId: string | null;
  costProvenance: AgentRecord["costProvenance"];
  herdrCoreId: string | null;
  hcTerminal: string | null;
  hcAddress: string | null;
  herdrSpace: string | null;
  herdrSpaceName: string | null;
  herdrTab: string | null;
  herdrTabName: string | null;
  herdrPane: string | null;
  status: AgentStatus;
  terminalState: string | null;
  startedAt: Date;
  lastHeartbeatAt: Date;
  lastActivityAt: Date;
  endedAt: Date | null;
  exitReason: string | null;
  seenCount: number;
  firstMetadata: Record<string, unknown>;
  metadata: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
};

export type InMemorySnapshotState = {
  readonly agentsByKey: ReadonlyMap<string, StoredAgent>;
  readonly agentsById: ReadonlyMap<string, StoredAgent>;
  readonly worktrees: ReadonlyMap<string, AgentWorktree>;
  readonly links: ReadonlyMap<string, AgentLink>;
  readonly plans: ReadonlyMap<string, AgentPlan>;
  readonly activePriorityForAgent?: (
    agentId: string,
    coreId: string | null,
    terminalId: string | null,
  ) => HerdrPriorityLevel | null;
};

export function toAgentRecord(stored: StoredAgent): AgentRecord {
  return AgentRecordSchema.parse({
    ...stored,
    startedAt: stored.startedAt.toISOString(),
    lastHeartbeatAt: stored.lastHeartbeatAt.toISOString(),
    lastActivityAt: stored.lastActivityAt.toISOString(),
    endedAt: stored.endedAt?.toISOString() ?? null,
    createdAt: stored.createdAt.toISOString(),
    updatedAt: stored.updatedAt.toISOString(),
  });
}

export function joinParts(
  parts: readonly (string | null | undefined)[],
  sep: string,
): string {
  return parts
    .flatMap((part) => (part == null || part.length === 0 ? [] : [part]))
    .join(sep);
}

export function readAgentBranchAndWorktree(agent: StoredAgent) {
  const parsed = AgentMetadataSchema.safeParse(agent.metadata);
  return parsed.success
    ? {
        branch: parsed.data.branch ?? null,
        worktree: parsed.data.worktree ?? null,
      }
    : { branch: null, worktree: null };
}

function matchesAgentFilter(
  agent: StoredAgent,
  input: ListAgentsInput,
  queryLower: string | undefined,
): boolean {
  if (input.status !== undefined && agent.status !== input.status) return false;
  if (input.initiator !== undefined && agent.initiator !== input.initiator) {
    return false;
  }
  if (input.activeOnly === true && !isLiveAgentStatus(agent.status)) {
    return false;
  }
  if (
    input.machine !== undefined &&
    agent.hostname !== input.machine &&
    agent.machineId !== input.machine
  ) {
    return false;
  }
  if (input.harness !== undefined && agent.harness !== input.harness) {
    return false;
  }
  if (input.parentKey !== undefined && agent.parentKey !== input.parentKey) {
    return false;
  }
  if (queryLower === undefined) return true;
  const { branch, worktree } = readAgentBranchAndWorktree(agent);
  const haystack = joinParts(
    [
      agent.key,
      agent.name,
      agent.hostname,
      agent.machineId,
      agent.harness,
      agent.model,
      agent.sessionId,
      agent.hcAddress,
      branch,
      worktree,
    ],
    " ",
  ).toLowerCase();
  return haystack.includes(queryLower);
}

function collectInMemoryLinksForPage(
  links: Iterable<AgentLink>,
  idToKey: ReadonlyMap<string, string>,
  countsByKey: Record<string, AgentLinkCounts>,
  topLinksByKey: Record<string, AgentLinkSummary[]>,
): void {
  const linksByAgentId = new Map<string, AgentLink[]>();
  for (const link of links) {
    const key = idToKey.get(link.agentId);
    const entry = key === undefined ? undefined : countsByKey[key];
    if (entry === undefined) continue;
    accumulateLinkKindCount(entry, link.kind, 1);
    const bucket = linksByAgentId.get(link.agentId) ?? [];
    bucket.push(link);
    linksByAgentId.set(link.agentId, bucket);
  }
  for (const [agentId, agentLinks] of linksByAgentId.entries()) {
    const key = idToKey.get(agentId);
    if (key !== undefined) topLinksByKey[key] = selectTopAgentLinks(agentLinks);
  }
}

function buildInMemoryListEnrichments(
  state: InMemorySnapshotState,
  page: readonly StoredAgent[],
): {
  readonly countsByKey: Record<string, AgentLinkCounts>;
  readonly prioritiesByKey: Record<string, HerdrPriorityLevel>;
  readonly topLinksByKey: Record<string, AgentLinkSummary[]>;
} {
  const idToKey = new Map<string, string>();
  const countsByKey: Record<string, AgentLinkCounts> = {};
  const prioritiesByKey: Record<string, HerdrPriorityLevel> = {};
  const topLinksByKey: Record<string, AgentLinkSummary[]> = {};
  for (const agent of page) {
    idToKey.set(agent.id, agent.key);
    countsByKey[agent.key] = emptyAgentLinkCounts();
    topLinksByKey[agent.key] = [];
    const priority =
      state.activePriorityForAgent?.(
        agent.id,
        agent.herdrCoreId,
        agent.hcTerminal,
      ) ?? null;
    if (priority !== null) prioritiesByKey[agent.key] = priority;
  }
  collectInMemoryLinksForPage(
    state.links.values(),
    idToKey,
    countsByKey,
    topLinksByKey,
  );
  for (const plan of state.plans.values()) {
    const key = idToKey.get(plan.agentId);
    const entry = key === undefined ? undefined : countsByKey[key];
    if (entry !== undefined) entry.plans += 1;
  }
  return { countsByKey, prioritiesByKey, topLinksByKey };
}

export function listInMemoryAgents(
  state: InMemorySnapshotState,
  input: ListAgentsInput,
): ListAgentsOutput {
  const limit = input.limit ?? 50;
  const queryLower = input.query?.toLowerCase();
  const filtered = [...state.agentsByKey.values()]
    .filter((agent) => matchesAgentFilter(agent, input, queryLower))
    .toSorted((left, right) => {
      const timeDiff =
        right.lastHeartbeatAt.getTime() - left.lastHeartbeatAt.getTime();
      return timeDiff === 0 ? left.key.localeCompare(right.key) : timeDiff;
    });

  const total = filtered.length;
  let startIndex = 0;
  if (input.cursor !== undefined) {
    const cursorIdx = filtered.findIndex((agent) => agent.key === input.cursor);
    startIndex = cursorIdx === -1 ? 0 : cursorIdx + 1;
  }
  const page = filtered.slice(startIndex, startIndex + limit);
  const hasMore = startIndex + limit < filtered.length;
  const last = page.at(-1);
  const { countsByKey, prioritiesByKey, topLinksByKey } =
    buildInMemoryListEnrichments(state, page);
  return {
    items: page.map((agent) => toAgentRecord(agent)),
    nextCursor: hasMore && last !== undefined ? last.key : null,
    total,
    countsByKey,
    prioritiesByKey,
    topLinksByKey,
    usageByKey: {},
  };
}

function collectDerivedLinks(
  state: InMemorySnapshotState,
  seedIds: ReadonlySet<string>,
): LinkWithAgent[] {
  const derived: LinkWithAgent[] = [];
  let frontier = new Set<string>(seedIds);
  const seen = new Set<string>(seedIds);
  for (let depth = 0; depth < 5 && frontier.size > 0; depth += 1) {
    const nextFrontier = new Set<string>();
    for (const link of state.links.values()) {
      if (
        link.viaLinkId === null ||
        !frontier.has(link.viaLinkId) ||
        seen.has(link.id)
      ) {
        continue;
      }
      seen.add(link.id);
      nextFrontier.add(link.id);
      const agent = state.agentsById.get(link.agentId);
      if (agent !== undefined) {
        derived.push({ ...link, agent: toAgentRecord(agent) });
      }
    }
    frontier = nextFrontier;
  }
  return derived;
}

export function findInMemoryLinksByRef(
  state: InMemorySnapshotState,
  input: LinksByRefInput,
): LinksByRefOutput {
  const { kind } = input;
  const candidateSet =
    kind === "pr"
      ? new Set(
          pullRequestRefCandidates(input.refId).map((c) => c.toLowerCase()),
        )
      : null;
  const direct: LinkWithAgent[] = [];
  const directIds = new Set<string>();
  for (const link of state.links.values()) {
    if (link.kind !== kind) continue;
    const matched =
      candidateSet === null
        ? link.refId === input.refId
        : candidateSet.has(link.refId.toLowerCase());
    if (!matched) continue;
    const agent = state.agentsById.get(link.agentId);
    if (agent === undefined) continue;
    direct.push({ ...link, agent: toAgentRecord(agent) });
    directIds.add(link.id);
  }
  const derivedLinks =
    input.includeDerived !== false && directIds.size > 0
      ? collectDerivedLinks(state, directIds)
      : [];
  return { links: direct, derivedLinks };
}

function buildInMemoryRefFilter(
  kind: LinksByKindInput["kind"],
  refIds: readonly string[] | undefined,
): ReadonlySet<string> | null {
  if (refIds === undefined || refIds.length === 0) return null;
  if (kind !== "pr") return new Set(refIds);
  const expanded = new Set<string>();
  for (const ref of refIds) {
    for (const candidate of pullRequestRefCandidates(ref)) {
      expanded.add(candidate.toLowerCase());
    }
  }
  return expanded;
}

function matchesKindFilter(
  link: AgentLink,
  input: LinksByKindInput,
  refFilter: ReadonlySet<string> | null,
): boolean {
  if (link.kind !== input.kind) return false;
  if (input.updatedAfter !== undefined && link.updatedAt < input.updatedAfter) {
    return false;
  }
  if (refFilter === null) return true;
  const key = input.kind === "pr" ? link.refId.toLowerCase() : link.refId;
  return refFilter.has(key);
}

export function listInMemoryLinksByKind(
  state: InMemorySnapshotState,
  input: LinksByKindInput,
): LinksByKindOutput {
  const limit = input.limit ?? 500;
  const refFilter = buildInMemoryRefFilter(input.kind, input.refIds);
  const items: LinkWithAgent[] = [];
  for (const link of state.links.values()) {
    if (!matchesKindFilter(link, input, refFilter)) continue;
    const agent = state.agentsById.get(link.agentId);
    if (agent !== undefined) {
      items.push({ ...link, agent: toAgentRecord(agent) });
    }
  }
  items.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  return { items: items.slice(0, limit) };
}

export function countStoredAgentsByStatus(
  agents: Iterable<Pick<StoredAgent, "status">>,
): Record<AgentStatus, number> {
  const counts: Record<AgentStatus, number> = {
    active: 0,
    idle: 0,
    blocked: 0,
    ended: 0,
    stale: 0,
  };
  for (const agent of agents) counts[agent.status] += 1;
  return counts;
}
