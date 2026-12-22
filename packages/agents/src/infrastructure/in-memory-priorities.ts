import type {
  HerdrPriorityLevel,
  PriorityDelete,
  PriorityImport,
  PriorityPut,
  PriorityState,
} from "#shared/contract.ts";
import {
  emptyPriorityState,
  evaluatePriorityDelete,
  evaluatePriorityPut,
  shouldImportPriority,
  toPriorityState,
  type StoredPriorityRecord,
} from "#domain/priorities.ts";
import type { PriorityMutationResult } from "#infrastructure/repository.ts";

function priorityKey(coreId: string, terminalId: string): string {
  return `${coreId}\u0000${terminalId}`;
}

export class InMemoryPrioritiesStore {
  readonly #priorities = new Map<string, StoredPriorityRecord>();
  readonly #agentIds = new Map<string, string>();
  readonly #resolveAgentId:
    | ((coreId: string, terminalId: string) => string | null)
    | undefined;
  readonly #getAgentHeartbeatAt: ((agentId: string) => Date | null) | undefined;

  constructor(
    resolveAgentId?: (coreId: string, terminalId: string) => string | null,
    getAgentHeartbeatAt?: (agentId: string) => Date | null,
  ) {
    this.#resolveAgentId = resolveAgentId;
    this.#getAgentHeartbeatAt = getAgentHeartbeatAt;
  }

  backlinkAgent(
    coreId: string,
    terminalId: string,
    agentId: string,
    candidateHeartbeatAt?: Date,
  ): void {
    const key = priorityKey(coreId, terminalId);
    if (!this.#priorities.has(key)) return;
    const currentOwnerId = this.#agentIds.get(key);
    if (currentOwnerId === agentId) return;
    if (currentOwnerId !== undefined && candidateHeartbeatAt !== undefined) {
      const ownerHeartbeatAt =
        this.#getAgentHeartbeatAt?.(currentOwnerId) ?? null;
      if (
        ownerHeartbeatAt !== null &&
        ownerHeartbeatAt > candidateHeartbeatAt
      ) {
        return;
      }
    }
    this.#agentIds.set(key, agentId);
  }

  getLinkedAgentId(coreId: string, terminalId: string): string | null {
    return this.#agentIds.get(priorityKey(coreId, terminalId)) ?? null;
  }

  activePriorityForAgent(
    agentId: string,
    coreId: string | null,
    terminalId: string | null,
  ): HerdrPriorityLevel | null {
    if (coreId !== null && terminalId !== null) {
      const key = priorityKey(coreId, terminalId);
      const linkedId = this.#agentIds.get(key);
      if (linkedId !== undefined && linkedId !== agentId) return null;
      const row = this.#priorities.get(key);
      return row !== undefined && !row.ended && row.priority !== null
        ? row.priority
        : null;
    }
    for (const [key, linkedId] of this.#agentIds.entries()) {
      if (linkedId !== agentId) continue;
      const row = this.#priorities.get(key);
      if (row !== undefined && !row.ended && row.priority !== null) {
        return row.priority;
      }
    }
    return null;
  }

  findPriority(coreId: string, terminalId: string): PriorityState | null {
    const row = this.#priorities.get(priorityKey(coreId, terminalId));
    return row === undefined ? null : toPriorityState(row);
  }

  getPriority(coreId: string, terminalId: string): PriorityState {
    return (
      this.findPriority(coreId, terminalId) ??
      emptyPriorityState(coreId, terminalId)
    );
  }

  listPriorities(): PriorityState[] {
    return [...this.#priorities.values()]
      .filter((row) => row.priority !== null && !row.ended)
      .toSorted((left, right) => {
        const pDiff = (left.priority ?? "").localeCompare(right.priority ?? "");
        if (pDiff !== 0) return pDiff;
        const timeDiff = right.updatedAt.getTime() - left.updatedAt.getTime();
        if (timeDiff !== 0) return timeDiff;
        const coreDiff = left.coreId.localeCompare(right.coreId);
        return coreDiff === 0
          ? left.terminalId.localeCompare(right.terminalId)
          : coreDiff;
      })
      .map((row) => toPriorityState(row));
  }

  putPriority(
    coreId: string,
    terminalId: string,
    input: PriorityPut,
    now: Date,
  ): PriorityMutationResult {
    const key = priorityKey(coreId, terminalId);
    const existing = this.#priorities.get(key) ?? null;
    const decision = evaluatePriorityPut(
      { coreId, terminalId },
      existing,
      input,
      now,
    );
    if (decision.kind === "write") {
      this.#priorities.set(key, decision.next);
      if (!this.#agentIds.has(key)) {
        const linked = this.#resolveAgentId?.(coreId, terminalId) ?? null;
        if (linked !== null) this.#agentIds.set(key, linked);
      }
    }
    return { applied: decision.applied, state: decision.state };
  }

  deletePriority(
    coreId: string,
    terminalId: string,
    input: PriorityDelete,
    now: Date,
  ): PriorityMutationResult {
    const key = priorityKey(coreId, terminalId);
    const existing = this.#priorities.get(key) ?? null;
    const decision = evaluatePriorityDelete(
      { coreId, terminalId },
      existing,
      input,
      now,
    );
    if (decision.kind === "write") {
      this.#priorities.set(key, decision.next);
    }
    return { applied: decision.applied, state: decision.state };
  }

  importPriorities(input: PriorityImport, now: Date): number {
    let imported = 0;
    for (const entry of input.priorities) {
      const key = priorityKey(entry.coreId, entry.terminalId);
      const existing = this.#priorities.get(key) ?? null;
      if (!shouldImportPriority(existing?.origin ?? null, input.source)) {
        continue;
      }
      this.#priorities.set(key, {
        coreId: entry.coreId,
        terminalId: entry.terminalId,
        priority: entry.priority,
        ended: false,
        revision: (existing?.revision ?? 0) + 1,
        updatedAt: now,
        title: entry.title ?? null,
        machineName: entry.machineName ?? null,
        origin: input.source,
      });
      if (!this.#agentIds.has(key)) {
        const linked =
          this.#resolveAgentId?.(entry.coreId, entry.terminalId) ?? null;
        if (linked !== null) this.#agentIds.set(key, linked);
      }
      imported += 1;
    }
    return imported;
  }

  markTerminalEnded(coreId: string, terminalId: string, now: Date): void {
    const key = priorityKey(coreId, terminalId);
    const existing = this.#priorities.get(key);
    if (existing !== undefined && !existing.ended) {
      this.#priorities.set(key, {
        ...existing,
        priority: null,
        ended: true,
        revision: existing.revision + 1,
        updatedAt: now,
        origin: "user",
      });
    }
  }
}
