import type {
  AgentRecord,
  ParsedAgentTarget,
  ResolveTargetOutput,
} from "#shared/contract.ts";
import { parseAgentTarget } from "#domain/target.ts";
import {
  joinParts,
  readAgentBranchAndWorktree,
  toAgentRecord,
  type InMemorySnapshotState,
  type StoredAgent,
} from "#infrastructure/in-memory-search.ts";
import { sortAgentsByLiveness } from "#infrastructure/repository.ts";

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
