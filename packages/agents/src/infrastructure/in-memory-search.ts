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
  type LinksByRefInput,
  type LinksByRefOutput,
  type LinkWithAgent,
  type ListAgentsInput,
  type ListAgentsOutput,
  type ParsedAgentTarget,
  type ResolveTargetOutput,
} from "#shared/contract.ts";
import { isLiveAgentStatus } from "#domain/staleness.ts";
import { parseAgentTarget } from "#domain/target.ts";
import {
  accumulateLinkKindCount,
  emptyAgentLinkCounts,
  selectTopAgentLinks,
  sortAgentsByLiveness,
} from "#infrastructure/repository.ts";

export type StoredAgent = {
  id: string;
  key: AgentKey;
  kind: AgentRecord["kind"];
  name: string;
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

function joinParts(
  parts: readonly (string | null | undefined)[],
  sep: string,
): string {
  return parts
    .flatMap((part) => (part == null || part.length === 0 ? [] : [part]))
    .join(sep);
}

function readAgentBranchAndWorktree(agent: StoredAgent) {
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

function matchesPrRef(
  refId: string,
  prNumber: number,
  repo: string | null,
): boolean {
  const normalized = refId.toLowerCase();
  const suffix = `#${String(prNumber)}`;
  return repo === null
    ? normalized === suffix ||
        normalized === String(prNumber) ||
        normalized.endsWith(suffix)
    : normalized === `${repo.toLowerCase()}${suffix}` ||
        normalized === String(prNumber) ||
        normalized === suffix;
}

function matchByLinkKind(
  state: InMemorySnapshotState,
  kind: "tracker_issue" | "forum_post" | "incident",
  refId: string,
): StoredAgent[] {
  const targetRef = refId.toUpperCase();
  return [...state.links.values()].flatMap((link) => {
    if (link.kind !== kind || link.refId.toUpperCase() !== targetRef) return [];
    const agent = state.agentsById.get(link.agentId);
    return agent === undefined ? [] : [agent];
  });
}

function matchByPr(
  state: InMemorySnapshotState,
  prNumber: number,
  repo: string | null,
): StoredAgent[] {
  return [...state.links.values()].flatMap((link) => {
    if (link.kind !== "pr" || !matchesPrRef(link.refId, prNumber, repo)) {
      return [];
    }
    const agent = state.agentsById.get(link.agentId);
    return agent === undefined ? [] : [agent];
  });
}

function matchByHcAddress(
  state: InMemorySnapshotState,
  parsed: Extract<ParsedAgentTarget, { kind: "hc_address" }>,
): StoredAgent[] {
  return [...state.agentsByKey.values()].filter((agent) => {
    const sameCoreTerminal =
      parsed.coreId !== null &&
      parsed.terminalId !== null &&
      agent.herdrCoreId === parsed.coreId &&
      agent.hcTerminal === parsed.terminalId;
    return agent.hcAddress === parsed.hcAddress || sameCoreTerminal;
  });
}

function matchByWorktree(
  state: InMemorySnapshotState,
  hostname: string,
  wtPath: string,
): StoredAgent[] {
  const fromWorktrees = [...state.worktrees.values()].flatMap((wt) => {
    const sameHost = wt.hostname === hostname || wt.machineId === hostname;
    if (!sameHost || wt.path !== wtPath) return [];
    const agent = state.agentsById.get(wt.agentId);
    return agent === undefined ? [] : [agent];
  });
  const fromMetadata = [...state.agentsByKey.values()].filter((agent) => {
    const sameHost =
      agent.hostname === hostname || agent.machineId === hostname;
    return sameHost && readAgentBranchAndWorktree(agent).worktree === wtPath;
  });
  return [...fromWorktrees, ...fromMetadata];
}

function matchByQuery(
  state: InMemorySnapshotState,
  query: string,
): StoredAgent[] {
  const needle = query.toLowerCase();
  return [...state.agentsByKey.values()].filter((agent) => {
    const { branch } = readAgentBranchAndWorktree(agent);
    return joinParts([agent.key, agent.name, branch, agent.sessionId], " ")
      .toLowerCase()
      .includes(needle);
  });
}

function resolveTargetMatches(
  state: InMemorySnapshotState,
  parsed: ParsedAgentTarget,
): { readonly matches: StoredAgent[]; readonly matchedVia: string } {
  switch (parsed.kind) {
    case "agent_key": {
      const found = state.agentsByKey.get(parsed.agentKey);
      return {
        matches: found === undefined ? [] : [found],
        matchedVia: parsed.kind,
      };
    }
    case "tracker_issue":
    case "forum_post":
    case "incident": {
      return {
        matches: matchByLinkKind(state, parsed.kind, parsed.refId),
        matchedVia: `link:${parsed.kind}`,
      };
    }
    case "pr": {
      return {
        matches: matchByPr(state, parsed.prNumber, parsed.repo),
        matchedVia: "link:pr",
      };
    }
    case "hc_address": {
      return {
        matches: matchByHcAddress(state, parsed),
        matchedVia: parsed.kind,
      };
    }
    case "worktree": {
      return {
        matches: matchByWorktree(state, parsed.hostname, parsed.path),
        matchedVia: parsed.kind,
      };
    }
    case "query": {
      return {
        matches: matchByQuery(state, parsed.query),
        matchedVia: parsed.kind,
      };
    }
  }
}

export function resolveInMemoryTarget(
  state: InMemorySnapshotState,
  target: string,
): ResolveTargetOutput {
  const parsed = parseAgentTarget(target);
  const { matches, matchedVia } = resolveTargetMatches(state, parsed);
  const unique = new Map<string, AgentRecord>();
  for (const agent of matches) unique.set(agent.key, toAgentRecord(agent));
  const agents = sortAgentsByLiveness([...unique.values()]);
  return {
    parsed,
    agents,
    primaryAgent: agents[0] ?? null,
    matchedVia,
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
  const direct: LinkWithAgent[] = [];
  const directIds = new Set<string>();
  for (const link of state.links.values()) {
    if (link.kind !== kind || link.refId !== input.refId) continue;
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
