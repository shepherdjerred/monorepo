import type { AgentStatus } from "#shared/contract.ts";
import { RECOVERED_SHELL_EXIT_REASON } from "@shepherdjerred/agent-identity/registry-contract";

export const DEFAULT_STALE_AFTER_SECONDS = 300;

export const LIVE_AGENT_STATUSES: readonly AgentStatus[] = [
  "active",
  "idle",
  "blocked",
];

const LIVE_STATUS_SET = new Set<AgentStatus>(LIVE_AGENT_STATUSES);

const STATUS_RANK: Readonly<Record<AgentStatus, number>> = {
  active: 0,
  idle: 1,
  blocked: 2,
  stale: 3,
  ended: 4,
};

export function isLiveAgentStatus(status: AgentStatus): boolean {
  return LIVE_STATUS_SET.has(status);
}

/** Live agents first, then the most recent heartbeat. Heartbeats are ISO strings. */
export function compareAgentLiveness(
  left: { readonly status: AgentStatus; readonly lastHeartbeatAt: string },
  right: { readonly status: AgentStatus; readonly lastHeartbeatAt: string },
): number {
  const rankDiff = STATUS_RANK[left.status] - STATUS_RANK[right.status];
  return rankDiff === 0
    ? right.lastHeartbeatAt.localeCompare(left.lastHeartbeatAt)
    : rankDiff;
}

export function predatesShellRecovery(
  agent: { readonly endedAt: Date | null; readonly exitReason: string | null },
  observedAt: Date,
): boolean {
  return (
    agent.exitReason === RECOVERED_SHELL_EXIT_REASON &&
    agent.endedAt !== null &&
    observedAt.getTime() < agent.endedAt.getTime()
  );
}

export function staleCutoffDate(
  now: Date,
  staleAfterSeconds: number = DEFAULT_STALE_AFTER_SECONDS,
): Date {
  return new Date(now.getTime() - staleAfterSeconds * 1000);
}

export function isAgentStale(
  agent: { readonly status: AgentStatus; readonly lastHeartbeatAt: Date },
  now: Date,
  staleAfterSeconds: number = DEFAULT_STALE_AFTER_SECONDS,
): boolean {
  return (
    isLiveAgentStatus(agent.status) &&
    agent.lastHeartbeatAt.getTime() <=
      staleCutoffDate(now, staleAfterSeconds).getTime()
  );
}

export function heartbeatAgeSeconds(lastHeartbeatAt: Date, now: Date): number {
  return Math.max(
    0,
    Math.floor((now.getTime() - lastHeartbeatAt.getTime()) / 1000),
  );
}
