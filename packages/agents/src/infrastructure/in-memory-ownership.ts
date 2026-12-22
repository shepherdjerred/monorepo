import type {
  AgentKey,
  AgentLink,
  AgentOrphansInput,
  AgentOrphansOutput,
  AgentOwnership,
  AgentRecord,
  AgentWorktree,
} from "#shared/contract.ts";
import {
  buildAgentOwnership,
  graphFromAgents,
  listAgentOrphans,
  subtreeKeys,
  type PullRequestLinkRow,
  type WorktreeOwnershipRow,
} from "#domain/ownership.ts";
import {
  toAgentRecord,
  type InMemorySnapshotState,
} from "#infrastructure/in-memory-search.ts";

function agentKeyFor(
  agentId: string,
  explicit: AgentKey | undefined,
  state: InMemorySnapshotState,
): AgentKey {
  const agentKey = explicit ?? state.agentsById.get(agentId)?.key;
  if (agentKey === undefined) {
    throw new Error(`Registry row ${agentId} is missing its agent`);
  }
  return agentKey;
}

function ownershipWorktrees(
  state: InMemorySnapshotState,
): (AgentWorktree & { readonly agentKey: AgentKey })[] {
  return [...state.worktrees.values()].map((worktree) => ({
    ...worktree,
    agentKey: agentKeyFor(worktree.agentId, worktree.agentKey, state),
  }));
}

function ownershipLinks(
  state: InMemorySnapshotState,
): (AgentLink & { readonly agentKey: AgentKey })[] {
  return [...state.links.values()].map((link) => ({
    ...link,
    agentKey: agentKeyFor(link.agentId, undefined, state),
  }));
}

function recordsFrom(state: InMemorySnapshotState): AgentRecord[] {
  return [...state.agentsByKey.values()].map((agent) => toAgentRecord(agent));
}

export function ownershipFromMemory(
  state: InMemorySnapshotState,
  key: AgentKey,
): AgentOwnership | null {
  return buildAgentOwnership({
    key,
    agents: recordsFrom(state),
    worktrees: ownershipWorktrees(state),
    links: ownershipLinks(state),
  });
}

export function subtreeAgentsFromMemory(
  state: InMemorySnapshotState,
  rootKey: AgentKey,
): AgentRecord[] {
  const agents = recordsFrom(state);
  const keys = subtreeKeys(rootKey, graphFromAgents(agents));
  return agents.filter((agent) => keys.has(agent.key));
}

function worktreeRows(state: InMemorySnapshotState): WorktreeOwnershipRow[] {
  return [...state.worktrees.values()].map((worktree) => ({
    path: worktree.path,
    hostname: worktree.hostname,
    machineId: worktree.machineId,
    agentKey: agentKeyFor(worktree.agentId, worktree.agentKey, state),
    lastSeenAt: worktree.lastSeenAt,
    status: worktree.status,
  }));
}

function linkRows(state: InMemorySnapshotState): PullRequestLinkRow[] {
  return [...state.links.values()].map((link) => ({
    kind: link.kind,
    refId: link.refId,
    title: link.title,
    url: link.url,
    status: link.status,
    agentKey: agentKeyFor(link.agentId, undefined, state),
    updatedAt: link.updatedAt,
  }));
}

export function orphansFromMemory(
  state: InMemorySnapshotState,
  input: AgentOrphansInput,
): AgentOrphansOutput {
  return listAgentOrphans({
    kind: input.kind,
    limit: input.limit ?? 50,
    agents: recordsFrom(state),
    worktrees: worktreeRows(state),
    links: linkRows(state),
  });
}
