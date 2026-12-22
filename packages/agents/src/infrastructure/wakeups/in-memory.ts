import {
  AgentWakeupSchema,
  type AckWakeupInput,
  type AckWakeupOutput,
  type AgentKey,
  type AgentWakeup,
  type ClaimPendingWakeupsInput,
  type ClaimPendingWakeupsOutput,
  type EnqueueWakeupInput,
  type EnqueueWakeupOutput,
  type ListWakeupsInput,
  type ListWakeupsOutput,
} from "#shared/contract.ts";
import {
  MAX_WAKEUP_DELIVERY_ATTEMPTS,
  buildWakeupCreationFields,
  checkAgentWakeupEligibility,
  isWakeupClaimLeaseAvailable,
  matchesWakeupHost,
} from "#domain/wakeups.ts";
import type { StoredAgent } from "#infrastructure/in-memory-search.ts";
import { WakeupNotFoundError } from "#infrastructure/repository.ts";

function dedupeKey(input: {
  readonly agentKey: string;
  readonly prNumber: number;
  readonly eventKind: string;
  readonly headSha: string;
  readonly baseSha: string;
}): string {
  return [
    input.agentKey,
    String(input.prNumber),
    input.eventKind,
    input.headSha,
    input.baseSha,
  ].join("\u0000");
}

function eligibilityOfAgent(agent: StoredAgent) {
  return checkAgentWakeupEligibility({
    status: agent.status,
    terminalState: agent.terminalState,
    hostname: agent.hostname,
    machineId: agent.machineId,
    herdrCoreId: agent.herdrCoreId,
    hcTerminal: agent.hcTerminal,
    hcAddress: agent.hcAddress,
  });
}

export class InMemoryWakeupsStore {
  readonly #byId = new Map<string, AgentWakeup>();
  readonly #idByDedupe = new Map<string, string>();
  readonly #findAgentByKey: (key: AgentKey) => StoredAgent | undefined;

  constructor(findAgentByKey: (key: AgentKey) => StoredAgent | undefined) {
    this.#findAgentByKey = findAgentByKey;
  }

  enqueue = (
    input: EnqueueWakeupInput,
    now: Date,
  ): Promise<EnqueueWakeupOutput> => {
    const key = dedupeKey(input);
    const existingId = this.#idByDedupe.get(key);
    if (existingId !== undefined) {
      const existing = this.#byId.get(existingId);
      if (existing !== undefined) {
        return Promise.resolve({
          wakeup: { ...existing },
          created: false,
          deduplicated: true,
          suppressed: existing.status === "suppressed",
          reason: existing.suppressedReason,
        });
      }
    }

    const agent = this.#findAgentByKey(input.agentKey);
    if (agent === undefined) {
      return Promise.resolve({
        wakeup: null,
        created: false,
        deduplicated: false,
        suppressed: true,
        reason: "agent_not_found",
      });
    }

    const eligibility = eligibilityOfAgent(agent);
    const fields = buildWakeupCreationFields(agent, input, eligibility, now);
    const isoNow = now.toISOString();
    const record = AgentWakeupSchema.parse({
      id: crypto.randomUUID(),
      ...fields,
      metadata: input.metadata ?? {},
      deliveryError: null,
      attemptCount: 0,
      claimedAt: null,
      deliveredAt: null,
      expiresAt: fields.expiresAt.toISOString(),
      createdAt: isoNow,
      updatedAt: isoNow,
    });

    this.#byId.set(record.id, record);
    this.#idByDedupe.set(key, record.id);

    return Promise.resolve({
      wakeup: { ...record },
      created: true,
      deduplicated: false,
      suppressed: !eligibility.eligible,
      reason: eligibility.eligible ? null : eligibility.reason,
    });
  };

  #expireStalePending(nowMs: number, isoNow: string): void {
    for (const [id, wakeup] of this.#byId) {
      if (
        wakeup.status === "pending" &&
        Date.parse(wakeup.expiresAt) <= nowMs
      ) {
        this.#byId.set(id, {
          ...wakeup,
          status: "expired",
          claimedAt: null,
          updatedAt: isoNow,
        });
      }
    }
  }

  #tryClaimCandidate(
    candidate: AgentWakeup,
    isoNow: string,
  ): AgentWakeup | null {
    const agent = this.#findAgentByKey(candidate.agentKey);
    const eligibility =
      agent === undefined
        ? ({ eligible: false, reason: "agent_not_found" } as const)
        : eligibilityOfAgent(agent);

    if (!eligibility.eligible) {
      this.#byId.set(candidate.id, {
        ...candidate,
        status: "suppressed",
        suppressedReason: eligibility.reason,
        claimedAt: null,
        updatedAt: isoNow,
      });
      return null;
    }

    const updated: AgentWakeup = {
      ...candidate,
      claimedAt: isoNow,
      hostname: eligibility.hostname,
      machineId: eligibility.machineId,
      hcTerminal: eligibility.hcTerminal,
      hcAddress: eligibility.hcAddress,
      updatedAt: isoNow,
    };
    this.#byId.set(candidate.id, updated);
    return { ...updated };
  }

  claimPending = (
    input: ClaimPendingWakeupsInput,
    now: Date,
  ): Promise<ClaimPendingWakeupsOutput> => {
    const limit = input.limit ?? 10;
    const isoNow = now.toISOString();
    this.#expireStalePending(now.getTime(), isoNow);

    const candidates = [...this.#byId.values()]
      .filter(
        (wakeup) =>
          wakeup.status === "pending" &&
          isWakeupClaimLeaseAvailable(
            wakeup.claimedAt === null ? null : new Date(wakeup.claimedAt),
            now,
          ) &&
          matchesWakeupHost(wakeup, input),
      )
      .toSorted((left, right) => left.createdAt.localeCompare(right.createdAt));

    const claimed: AgentWakeup[] = [];
    for (const candidate of candidates) {
      if (claimed.length >= limit) break;
      const item = this.#tryClaimCandidate(candidate, isoNow);
      if (item !== null) claimed.push(item);
    }

    return Promise.resolve({ items: claimed });
  };

  ack = (input: AckWakeupInput, now: Date): Promise<AckWakeupOutput> => {
    const existing = this.#byId.get(input.id);
    if (existing === undefined) {
      return Promise.reject(new WakeupNotFoundError(input.id));
    }

    const isoNow = now.toISOString();
    const nextAttempts = existing.attemptCount + 1;
    let updated: AgentWakeup;
    if (input.outcome === "delivered") {
      updated = {
        ...existing,
        status: "delivered",
        deliveredAt: isoNow,
        deliveryError: null,
        attemptCount: nextAttempts,
        updatedAt: isoNow,
      };
    } else if (input.outcome === "suppressed") {
      updated = {
        ...existing,
        status: "suppressed",
        suppressedReason: input.reason ?? "suppressed_by_daemon",
        claimedAt: null,
        attemptCount: nextAttempts,
        updatedAt: isoNow,
      };
    } else {
      updated = {
        ...existing,
        status:
          nextAttempts >= MAX_WAKEUP_DELIVERY_ATTEMPTS ? "expired" : "pending",
        deliveryError: input.reason ?? "delivery_failed",
        claimedAt: null,
        attemptCount: nextAttempts,
        updatedAt: isoNow,
      };
    }

    this.#byId.set(updated.id, updated);
    return Promise.resolve({ wakeup: { ...updated } });
  };

  list = (input: ListWakeupsInput): Promise<ListWakeupsOutput> => {
    const limit = input.limit ?? 50;
    const items = [...this.#byId.values()]
      .filter((wakeup) => {
        if (input.agentKey !== undefined && wakeup.agentKey !== input.agentKey)
          return false;
        if (input.prNumber !== undefined && wakeup.prNumber !== input.prNumber)
          return false;
        if (
          input.eventKind !== undefined &&
          wakeup.eventKind !== input.eventKind
        )
          return false;
        if (input.status !== undefined && wakeup.status !== input.status)
          return false;
        if (
          input.hostname !== undefined &&
          !matchesWakeupHost(wakeup, { hostname: input.hostname })
        ) {
          return false;
        }
        return true;
      })
      .toSorted((left, right) => right.createdAt.localeCompare(left.createdAt))
      .slice(0, limit)
      .map((wakeup) => ({ ...wakeup }));

    return Promise.resolve({ items });
  };
}
