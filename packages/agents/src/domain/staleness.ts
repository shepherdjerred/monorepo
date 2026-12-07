import type { AgentStatus } from "#shared/contract.ts";

export const DEFAULT_STALE_AFTER_SECONDS = 300;

export const LIVE_AGENT_STATUSES: readonly AgentStatus[] = [
  "active",
  "idle",
  "blocked",
];

const LIVE_STATUS_SET = new Set<AgentStatus>(LIVE_AGENT_STATUSES);

export function isLiveAgentStatus(status: AgentStatus): boolean {
  return LIVE_STATUS_SET.has(status);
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
