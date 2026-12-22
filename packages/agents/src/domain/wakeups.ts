import type {
  AgentStatus,
  AgentWakeup,
  EnqueueWakeupInput,
} from "#shared/contract.ts";

export const DEFAULT_WAKEUP_TTL_SECONDS = 86_400;
export const WAKEUP_CLAIM_LEASE_SECONDS = 120;
export const MAX_WAKEUP_DELIVERY_ATTEMPTS = 3;

export type WakeupTargetAgent = {
  readonly status: AgentStatus;
  readonly terminalState: string | null;
  readonly hostname: string | null;
  readonly machineId: string | null;
  readonly herdrCoreId: string | null;
  readonly hcTerminal: string | null;
  readonly hcAddress: string | null;
};

export type WakeupEligibility =
  | {
      readonly eligible: true;
      readonly hostname: string;
      readonly machineId: string | null;
      readonly hcTerminal: string;
      readonly hcAddress: string | null;
    }
  | {
      readonly eligible: false;
      readonly reason: string;
    };

function nonEmpty(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

/** Normalizes a host identifier for case-insensitive matching across `.local` suffixes. */
export function normalizeWakeupHost(
  value: string | null | undefined,
): string | null {
  const cleaned = nonEmpty(value);
  if (cleaned === null) return null;
  return cleaned.replace(/\.local$/u, "").toLowerCase();
}

/** Extracts the bare Herdr terminal identifier from an agent record. */
export function extractWakeupTerminal(
  agent: Pick<WakeupTargetAgent, "hcTerminal" | "hcAddress">,
): string | null {
  const direct = nonEmpty(agent.hcTerminal);
  if (direct !== null) return direct;
  const address = nonEmpty(agent.hcAddress);
  if (address === null) return null;
  const stripped = address.replace(/^hc:\/\//iu, "");
  const slash = stripped.lastIndexOf("/");
  const bare = slash === -1 ? stripped : stripped.slice(slash + 1);
  return nonEmpty(bare);
}

/**
 * Strict wakeup safety guard: only live `active` or `idle` agents that are not
 * blocked on human input and have a known host + Herdr terminal may receive wakeups.
 */
export function checkAgentWakeupEligibility(
  agent: WakeupTargetAgent,
): WakeupEligibility {
  if (
    agent.status === "blocked" ||
    agent.terminalState?.trim().toLowerCase() === "blocked"
  ) {
    return { eligible: false, reason: "agent_blocked" };
  }
  if (agent.status !== "active" && agent.status !== "idle") {
    return { eligible: false, reason: `agent_not_live:${agent.status}` };
  }
  const hostname =
    nonEmpty(agent.hostname) ??
    nonEmpty(agent.machineId) ??
    nonEmpty(agent.herdrCoreId);
  const hcTerminal = extractWakeupTerminal(agent);
  if (hostname === null || hcTerminal === null) {
    return { eligible: false, reason: "missing_host_or_terminal" };
  }
  return {
    eligible: true,
    hostname,
    machineId: nonEmpty(agent.machineId) ?? nonEmpty(agent.herdrCoreId),
    hcTerminal,
    hcAddress: nonEmpty(agent.hcAddress),
  };
}

/** True when a stored wakeup belongs to the claiming host daemon. */
export function matchesWakeupHost(
  wakeup: Pick<AgentWakeup, "hostname" | "machineId">,
  query: { readonly hostname: string; readonly machineId?: string | undefined },
): boolean {
  const queryHosts = new Set<string>();
  const normalizedHost = normalizeWakeupHost(query.hostname);
  if (normalizedHost !== null) queryHosts.add(normalizedHost);
  const normalizedMachine = normalizeWakeupHost(query.machineId);
  if (normalizedMachine !== null) queryHosts.add(normalizedMachine);
  if (queryHosts.size === 0) return false;

  const wakeupHost = normalizeWakeupHost(wakeup.hostname);
  if (wakeupHost !== null && queryHosts.has(wakeupHost)) return true;
  const wakeupMachine = normalizeWakeupHost(wakeup.machineId);
  return wakeupMachine !== null && queryHosts.has(wakeupMachine);
}

export function isWakeupClaimLeaseAvailable(
  claimedAt: Date | null,
  now: Date,
): boolean {
  if (claimedAt === null) return true;
  return (
    now.getTime() - claimedAt.getTime() >= WAKEUP_CLAIM_LEASE_SECONDS * 1000
  );
}

export function wakeupExpiresAt(
  now: Date,
  ttlSeconds: number | undefined,
): Date {
  const seconds = ttlSeconds ?? DEFAULT_WAKEUP_TTL_SECONDS;
  return new Date(now.getTime() + seconds * 1000);
}

type WakeupCreationTarget = WakeupTargetAgent & {
  readonly id: string;
  readonly key: string;
};

type WakeupCreationFields = {
  readonly agentId: string;
  readonly agentKey: string;
  readonly hostname: string | null;
  readonly machineId: string | null;
  readonly hcTerminal: string | null;
  readonly hcAddress: string | null;
  readonly prNumber: number;
  readonly eventKind: EnqueueWakeupInput["eventKind"];
  readonly headSha: string;
  readonly baseSha: string;
  readonly status: "pending" | "suppressed";
  readonly message: string;
  readonly suppressedReason: string | null;
  readonly expiresAt: Date;
};

/** Builds the canonical persisted wakeup fields shared across repositories. */
export function buildWakeupCreationFields(
  agent: WakeupCreationTarget,
  input: EnqueueWakeupInput,
  eligibility: WakeupEligibility,
  now: Date,
): WakeupCreationFields {
  return {
    agentId: agent.id,
    agentKey: agent.key,
    hostname: eligibility.eligible ? eligibility.hostname : agent.hostname,
    machineId: eligibility.eligible
      ? eligibility.machineId
      : (agent.machineId ?? agent.herdrCoreId),
    hcTerminal: eligibility.eligible
      ? eligibility.hcTerminal
      : extractWakeupTerminal(agent),
    hcAddress: eligibility.eligible ? eligibility.hcAddress : agent.hcAddress,
    prNumber: input.prNumber,
    eventKind: input.eventKind,
    headSha: input.headSha,
    baseSha: input.baseSha,
    status: eligibility.eligible ? "pending" : "suppressed",
    message: input.message,
    suppressedReason: eligibility.eligible ? null : eligibility.reason,
    expiresAt: wakeupExpiresAt(now, input.ttlSeconds),
  };
}
