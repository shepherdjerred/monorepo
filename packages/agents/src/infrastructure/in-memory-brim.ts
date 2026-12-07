import type {
  BillingReading,
  BillingSnapshot,
  BrimCollectorInfo,
  BrimStoredStatus,
  MacBookPublication,
  PriorityDelete,
  PriorityImport,
  PriorityPut,
  PriorityState,
  QuotaHistorySample,
  QuotaReading,
  QuotaSnapshot,
} from "#shared/contract.ts";
import {
  HISTORY_RETENTION_SECONDS,
  buildBillingReading,
  buildQuotaReading,
  cocoaSeconds,
  collectorInfoFrom,
  computeFreshSnapshots,
  computeRankingSnapshots,
  emptyPriorityState,
  evaluatePriorityDelete,
  evaluatePriorityPut,
  shouldImportPriority,
  toPriorityState,
  type StoredPriorityRecord,
} from "#domain/brim.ts";
import type { PriorityMutationResult } from "#infrastructure/repository.ts";

type StoredQuotaReading = {
  readonly id: string;
  readonly status: BrimStoredStatus;
  readonly observedAt: number;
  readonly snapshot: QuotaSnapshot | undefined;
};

type StoredBillingReading = {
  readonly id: string;
  readonly status: BrimStoredStatus;
  readonly observedAt: number;
  readonly snapshot: BillingSnapshot | undefined;
};

function priorityKey(coreId: string, terminalId: string): string {
  return `${coreId}\u0000${terminalId}`;
}

function historyKey(
  provider: string,
  windowId: string,
  recordedAt: number,
): string {
  return `${provider}\u0000${windowId}\u0000${String(recordedAt)}`;
}

export class InMemoryBrimStore {
  #collectorCollectedAt: number | null = null;
  readonly #quotaReadings = new Map<string, StoredQuotaReading>();
  readonly #billingReadings = new Map<string, StoredBillingReading>();
  readonly #quotaHistory = new Map<string, QuotaHistorySample>();
  readonly #priorities = new Map<string, StoredPriorityRecord>();

  collector(): BrimCollectorInfo {
    return collectorInfoFrom(this.#collectorCollectedAt);
  }

  publish(publication: MacBookPublication, now: Date): void {
    if (
      this.#collectorCollectedAt === null ||
      publication.collectedAt > this.#collectorCollectedAt
    ) {
      for (const { provider, status, snapshot } of publication.quotas) {
        const existing = this.#quotaReadings.get(provider);
        this.#quotaReadings.set(provider, {
          id: provider,
          status,
          observedAt: publication.collectedAt,
          snapshot: snapshot ?? existing?.snapshot,
        });
      }
      for (const { platform, status, snapshot } of publication.billing) {
        const existing = this.#billingReadings.get(platform);
        this.#billingReadings.set(platform, {
          id: platform,
          status,
          observedAt: publication.collectedAt,
          snapshot: snapshot ?? existing?.snapshot,
        });
      }
      this.#collectorCollectedAt = publication.collectedAt;
    }

    const cutoff = cocoaSeconds(now) - HISTORY_RETENTION_SECONDS;
    for (const sample of publication.quotaHistory) {
      if (sample.recordedAt < cutoff) continue;
      const key = historyKey(
        sample.provider,
        sample.windowID,
        sample.recordedAt,
      );
      if (!this.#quotaHistory.has(key)) {
        this.#quotaHistory.set(key, sample);
      }
    }
    for (const [key, sample] of this.#quotaHistory.entries()) {
      if (sample.recordedAt < cutoff) {
        this.#quotaHistory.delete(key);
      }
    }
  }

  quotas(now: Date): QuotaReading[] {
    return [...this.#quotaReadings.values()]
      .toSorted((left, right) => left.id.localeCompare(right.id))
      .map((row) => buildQuotaReading(row, row.snapshot, now));
  }

  billing(now: Date): BillingReading[] {
    return [...this.#billingReadings.values()]
      .toSorted((left, right) => left.id.localeCompare(right.id))
      .map((row) => buildBillingReading(row, row.snapshot, now));
  }

  quotaHistory(now: Date): QuotaHistorySample[] {
    const cutoff = cocoaSeconds(now) - HISTORY_RETENTION_SECONDS;
    return [...this.#quotaHistory.values()]
      .filter((sample) => sample.recordedAt >= cutoff)
      .toSorted((left, right) => {
        if (left.recordedAt !== right.recordedAt) {
          return left.recordedAt - right.recordedAt;
        }
        const providerDiff = left.provider.localeCompare(right.provider);
        return providerDiff === 0
          ? left.windowID.localeCompare(right.windowID)
          : providerDiff;
      });
  }

  rankingSnapshots(now: Date): QuotaSnapshot[] {
    return computeRankingSnapshots(this.quotas(now), now);
  }

  freshSnapshots(now: Date): QuotaSnapshot[] {
    return computeFreshSnapshots(this.quotas(now), now);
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
