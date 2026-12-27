import {
  WorkerVitalsRecordSchema,
  type HostVitals,
  type WorkerVitalsRecord,
} from "#shared/contract.ts";

function extendedVitalsFields(input: HostVitals) {
  return {
    // Unlike onBattery, an omitted reading is unknown, not unchanged:
    // carrying the last one over would report old pressure as current.
    memoryPressure: input.memoryPressure ?? null,
    loadAvg1m: input.loadAvg1m ?? null,
    iowaitPct: input.iowaitPct ?? null,
    diskUsedPct: input.diskUsedPct ?? null,
    diskFreeGb: input.diskFreeGb ?? null,
    inodeUsedPct: input.inodeUsedPct ?? null,
    processCount: input.processCount ?? null,
  };
}

export function buildWorkerVitalsRecord(
  input: HostVitals,
  existing: WorkerVitalsRecord | undefined,
  now: Date,
): WorkerVitalsRecord {
  return WorkerVitalsRecordSchema.parse({
    machineId: input.machineId,
    hostname: input.hostname ?? existing?.hostname ?? null,
    platform: input.platform ?? existing?.platform ?? null,
    cpuUtilPct: input.cpuUtilPct,
    cpuCores: input.cpuCores,
    memoryUsedPct: input.memoryUsedPct,
    freeMemoryMb: input.freeMemoryMb,
    ...extendedVitalsFields(input),
    onBattery:
      input.onBattery === undefined
        ? (existing?.onBattery ?? null)
        : input.onBattery,
    observedAt: new Date(input.observedAt).toISOString(),
    lastDispatchedAt: existing?.lastDispatchedAt ?? null,
    updatedAt: now.toISOString(),
  });
}

export function sortWorkerVitals(
  vitals: Iterable<WorkerVitalsRecord>,
): WorkerVitalsRecord[] {
  return [...vitals].toSorted((left, right) => {
    const timeDiff = right.observedAt.localeCompare(left.observedAt);
    return timeDiff === 0
      ? left.machineId.localeCompare(right.machineId)
      : timeDiff;
  });
}

export class InMemoryWorkerVitalsStore {
  readonly #vitals = new Map<string, WorkerVitalsRecord>();

  recordIfPresent(hostVitals: HostVitals | undefined, now: Date): void {
    if (hostVitals === undefined) return;
    const existing = this.#vitals.get(hostVitals.machineId);
    this.#vitals.set(
      hostVitals.machineId,
      buildWorkerVitalsRecord(hostVitals, existing, now),
    );
  }

  touchDispatchedAt(machineId: string, dispatchedAt: Date): Promise<void> {
    const iso = dispatchedAt.toISOString();
    const direct = this.#vitals.get(machineId);
    if (direct !== undefined) {
      this.#vitals.set(machineId, {
        ...direct,
        lastDispatchedAt: iso,
        updatedAt: iso,
      });
      return Promise.resolve();
    }
    for (const [key, record] of this.#vitals.entries()) {
      if (record.hostname === machineId) {
        this.#vitals.set(key, {
          ...record,
          lastDispatchedAt: iso,
          updatedAt: iso,
        });
        return Promise.resolve();
      }
    }
    return Promise.resolve();
  }

  list(): WorkerVitalsRecord[] {
    return sortWorkerVitals(this.#vitals.values());
  }
}
