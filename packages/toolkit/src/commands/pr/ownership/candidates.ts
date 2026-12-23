import os from "node:os";
import { normalizeMachineId } from "@shepherdjerred/agent-identity/detect";
import { buildMergedSummaryClusters } from "@shepherdjerred/agent-identity/pr-ownership-clusters";
import type {
  OwnershipAgentSummary,
  PrOwnershipEntry,
} from "@shepherdjerred/agent-identity/pr-ownership-contract";
import type { AgentWorktree } from "@shepherdjerred/agent-identity/registry-contract";
import type { AgentStatus } from "@shepherdjerred/agent-identity/schema";
import { normalizeHarnessName } from "#lib/agent/daemon-entry.ts";
import {
  isShellProgram,
  type HerdrLocation,
  type HerdrTerminal,
} from "#lib/agent/herdr.ts";

export type PrOwnershipCandidate = {
  readonly key: string;
  readonly status: AgentStatus;
  readonly hcAddress: string | null;
  readonly hcTerminal: string | null;
  readonly herdrSpaceName: string | null;
  readonly herdrTabName: string | null;
  readonly branch: string | null;
  readonly score: number;
  readonly matchedTokens: readonly string[];
};

const STOP_WORDS = new Set([
  "add",
  "and",
  "chore",
  "ci",
  "docs",
  "feat",
  "fix",
  "for",
  "from",
  "herdr",
  "into",
  "main",
  "monorepo",
  "packages",
  "refactor",
  "shepherdjerred",
  "src",
  "test",
  "tests",
  "the",
  "update",
  "users",
  "with",
  "worktrees",
]);

const IDLE_TERMINAL_STATES = new Set(["idle", "waiting", "done"]);

function mapLiveTerminalStatus(state: string | null): AgentStatus {
  const normalized = state?.trim().toLowerCase() ?? "";
  if (normalized === "blocked") return "blocked";
  return IDLE_TERMINAL_STATES.has(normalized) ? "idle" : "active";
}

export function localMachineId(): string {
  try {
    return normalizeMachineId(os.hostname());
  } catch {
    return "local";
  }
}

export function normalizeMachineName(
  machine: string | null | undefined,
): string | null {
  const trimmed = machine?.trim() ?? "";
  if (trimmed.length === 0) return null;
  return trimmed.replace(/\.local$/u, "").toLowerCase();
}

function launchIdsConflict(
  agentLaunchId: string | null,
  terminal: HerdrTerminal,
): boolean {
  const termLaunchId = terminal.labels?.["sj.usage.launch"]?.trim() ?? "";
  return (
    agentLaunchId !== null &&
    agentLaunchId.length > 0 &&
    termLaunchId.length > 0 &&
    agentLaunchId !== termLaunchId
  );
}

function terminalMatchesAgent(
  agent: OwnershipAgentSummary,
  terminal: HerdrTerminal,
  localHost: string,
): boolean {
  if (agent.status === "ended" || agent.status === "stale") return false;
  if (launchIdsConflict(agent.launchId, terminal)) return false;
  if (agent.hcAddress !== null && agent.hcAddress === terminal.address) {
    return true;
  }
  if (agent.hcTerminal !== terminal.bare) return false;
  const termMachine = normalizeMachineName(terminal.machine ?? localHost);
  const agentHost = normalizeMachineName(
    agent.herdrCoreId ?? agent.machineId ?? agent.hostname,
  );
  return agentHost !== null && agentHost === termMachine;
}

function synthesizeTerminalAgent(
  terminal: HerdrTerminal,
  location: HerdrLocation | undefined,
  localHost: string,
  observedAt: string,
): OwnershipAgentSummary | null {
  if (isShellProgram(terminal.app)) return null;
  const harness = normalizeHarnessName(terminal.app);
  if (harness === undefined) return null;
  const coreId = terminal.machine ?? localHost;
  return {
    key: `${harness}:${coreId}-${terminal.bare}`,
    parentKey: null,
    status: mapLiveTerminalStatus(terminal.state),
    harness,
    machineId: coreId,
    hostname: coreId,
    launchId: terminal.labels?.["sj.usage.launch"] ?? null,
    herdrCoreId: coreId,
    hcTerminal: terminal.bare,
    hcAddress: terminal.address,
    herdrSpaceName: location?.spaceName ?? null,
    herdrTabName: location?.tabName ?? null,
    branch: null,
    lastHeartbeatAt: observedAt,
  };
}

export type OverlayHerdrInput = {
  readonly agents: readonly OwnershipAgentSummary[];
  readonly terminals: readonly HerdrTerminal[];
  readonly locations: ReadonlyMap<string, HerdrLocation>;
  readonly now: Date;
  readonly hostMachineId?: string | undefined;
};

/**
 * Overlays fresh `hc ls --json` live terminal states onto registry summaries so
 * sub-20s state transitions (e.g. an agent newly active or blocked) are visible.
 */
export function overlayLiveHerdrTerminals(
  input: OverlayHerdrInput,
): OwnershipAgentSummary[] {
  const { agents, terminals, locations, now } = input;
  const hostMachineId = input.hostMachineId ?? localMachineId();
  if (terminals.length === 0) return [...agents];
  const observedAt = now.toISOString();
  const matchedAddresses = new Set<string>();

  const updated = agents.map((agent) => {
    const match = terminals.find((term) =>
      terminalMatchesAgent(agent, term, hostMachineId),
    );
    if (match === undefined) return agent;
    matchedAddresses.add(match.address);
    const loc = locations.get(match.address);
    const nextStatus = mapLiveTerminalStatus(match.state);
    const nextHeartbeatAt =
      nextStatus === "active" || agent.lastHeartbeatAt.length === 0
        ? observedAt
        : agent.lastHeartbeatAt;
    return {
      ...agent,
      status: nextStatus,
      hcAddress: match.address,
      hcTerminal: match.bare,
      herdrSpaceName: loc?.spaceName ?? agent.herdrSpaceName,
      herdrTabName: loc?.tabName ?? agent.herdrTabName,
      lastHeartbeatAt: nextHeartbeatAt,
    };
  });

  for (const terminal of terminals) {
    if (matchedAddresses.has(terminal.address)) continue;
    const synthetic = synthesizeTerminalAgent(
      terminal,
      locations.get(terminal.address),
      hostMachineId,
      observedAt,
    );
    if (synthetic !== null) updated.push(synthetic);
  }
  return updated;
}

function tokenize(values: readonly (string | null | undefined)[]): Set<string> {
  const tokens = new Set<string>();
  for (const raw of values) {
    if (raw === null || raw === undefined) continue;
    for (const part of raw.toLowerCase().split(/[^a-z0-9]+/u)) {
      if (part.length >= 3 && !STOP_WORDS.has(part) && !/^\d+$/u.test(part)) {
        tokens.add(part);
      }
    }
  }
  return tokens;
}

function tokenOverlap(
  prTokens: ReadonlySet<string>,
  agentTokens: ReadonlySet<string>,
): { readonly score: number; readonly matched: string[] } {
  let score = 0;
  const matched: string[] = [];
  for (const token of prTokens) {
    if (agentTokens.has(token)) {
      score += 10;
      matched.push(token);
      continue;
    }
    if (token.length < 4) continue;
    for (const candidate of agentTokens) {
      if (
        candidate.length >= 4 &&
        (candidate.includes(token) || token.includes(candidate))
      ) {
        score += 4;
        matched.push(token);
        break;
      }
    }
  }
  return { score, matched: matched.toSorted() };
}

function collectLiveNonBlockedCandidates(
  agents: readonly OwnershipAgentSummary[],
): OwnershipAgentSummary[] {
  const { index, mergedOf } = buildMergedSummaryClusters(agents);
  const seenClusters = new Set<string>();
  const live: OwnershipAgentSummary[] = [];
  for (const agent of agents) {
    const cid = index.clusterIdOf(agent.key);
    if (seenClusters.has(cid)) continue;
    seenClusters.add(cid);
    const merged = mergedOf(agent.key);
    if (merged === null) continue;
    const isLiveNonBlocked =
      merged.status === "active" || merged.status === "idle";
    const hasHerdr = merged.hcAddress !== null || merged.hcTerminal !== null;
    if (isLiveNonBlocked && hasHerdr) live.push(merged);
  }
  return live;
}

function worktreeTokensByAgent(
  worktrees: readonly AgentWorktree[],
): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const wt of worktrees) {
    if (wt.status !== "active" || wt.agentKey === undefined) continue;
    const list = map.get(wt.agentKey) ?? [];
    if (wt.branch !== null) list.push(wt.branch);
    list.push(wt.path);
    map.set(wt.agentKey, list);
  }
  return map;
}

/**
 * Ranks live non-blocked Herdr agents as candidate owners for an `orphan` or
 * `queue_autopilot` PR by keyword overlap (domain/branch/space/tab) and liveness.
 */
export function suggestCandidateAgents(
  entry: PrOwnershipEntry,
  agents: readonly OwnershipAgentSummary[],
  worktrees: readonly AgentWorktree[],
  limit = 3,
): PrOwnershipCandidate[] {
  if (entry.state !== "orphan" && entry.state !== "queue_autopilot") return [];
  const prTokens = tokenize([
    entry.pr.title,
    entry.pr.branch,
    entry.pr.repo,
    ...entry.pr.labels,
  ]);
  const wtTokens = worktreeTokensByAgent(worktrees);
  const candidates = collectLiveNonBlockedCandidates(agents);

  const scored = candidates.map((agent) => {
    const agentTokens = tokenize([
      agent.herdrSpaceName,
      agent.herdrTabName,
      agent.branch,
      ...(wtTokens.get(agent.key) ?? []),
    ]);
    const overlap = tokenOverlap(prTokens, agentTokens);
    const livenessBonus = agent.status === "idle" ? 3 : 2;
    return {
      candidate: {
        key: agent.key,
        status: agent.status,
        hcAddress: agent.hcAddress,
        hcTerminal: agent.hcTerminal,
        herdrSpaceName: agent.herdrSpaceName,
        herdrTabName: agent.herdrTabName,
        branch: agent.branch,
        score: overlap.score + livenessBonus,
        matchedTokens: overlap.matched,
      },
      heartbeat: agent.lastHeartbeatAt,
    };
  });

  return scored
    .toSorted((left, right) => {
      const scoreDiff = right.candidate.score - left.candidate.score;
      if (scoreDiff !== 0) return scoreDiff;
      const hbDiff = right.heartbeat.localeCompare(left.heartbeat);
      return hbDiff === 0
        ? left.candidate.key.localeCompare(right.candidate.key)
        : hbDiff;
    })
    .slice(0, limit)
    .map((row) => row.candidate);
}
