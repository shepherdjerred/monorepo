import {
  WorkerVitalsRecordSchema,
  type HostVitals,
  type WorkerVitalsRecord,
} from "#shared/contract.ts";
import type {
  Prisma,
  PrismaClient,
  WorkerVitals as PrismaWorkerVitalsRow,
} from "#generated/prisma/client.ts";
import type { AgentsRepository } from "#infrastructure/repository.ts";

function toWorkerVitalsRecord(row: PrismaWorkerVitalsRow): WorkerVitalsRecord {
  return WorkerVitalsRecordSchema.parse({
    machineId: row.machineId,
    hostname: row.hostname,
    platform: row.platform,
    cpuUtilPct: row.cpuUtilPct,
    cpuCores: row.cpuCores,
    memoryUsedPct: row.memoryUsedPct,
    freeMemoryMb: row.freeMemoryMb,
    memoryPressure: row.memoryPressure,
    loadAvg1m: row.loadAvg1m,
    iowaitPct: row.iowaitPct,
    diskUsedPct: row.diskUsedPct,
    diskFreeGb: row.diskFreeGb,
    inodeUsedPct: row.inodeUsedPct,
    processCount: row.processCount,
    onBattery: row.onBattery,
    observedAt: row.observedAt.toISOString(),
    lastDispatchedAt: row.lastDispatchedAt?.toISOString() ?? null,
    updatedAt: row.updatedAt.toISOString(),
  });
}

export async function upsertWorkerVitalsInTx(
  tx: Prisma.TransactionClient,
  hostVitals: HostVitals,
  now: Date,
): Promise<void> {
  const observedAt = new Date(hostVitals.observedAt);
  const metrics = {
    cpuUtilPct: hostVitals.cpuUtilPct,
    cpuCores: hostVitals.cpuCores,
    memoryUsedPct: hostVitals.memoryUsedPct,
    freeMemoryMb: hostVitals.freeMemoryMb,
    // Unlike the host facts below, an omitted reading is unknown, not unchanged:
    // carrying the last one over would report old pressure as current.
    memoryPressure: hostVitals.memoryPressure ?? null,
    loadAvg1m: hostVitals.loadAvg1m ?? null,
    iowaitPct: hostVitals.iowaitPct ?? null,
    diskUsedPct: hostVitals.diskUsedPct ?? null,
    diskFreeGb: hostVitals.diskFreeGb ?? null,
    inodeUsedPct: hostVitals.inodeUsedPct ?? null,
    processCount: hostVitals.processCount ?? null,
    observedAt,
    updatedAt: now,
  };
  await tx.workerVitals.upsert({
    where: { machineId: hostVitals.machineId },
    create: {
      machineId: hostVitals.machineId,
      hostname: hostVitals.hostname ?? null,
      platform: hostVitals.platform ?? null,
      onBattery: hostVitals.onBattery ?? null,
      lastDispatchedAt: null,
      ...metrics,
    },
    update: {
      ...(hostVitals.hostname === undefined
        ? {}
        : { hostname: hostVitals.hostname }),
      ...(hostVitals.platform === undefined
        ? {}
        : { platform: hostVitals.platform }),
      ...(hostVitals.onBattery === undefined
        ? {}
        : { onBattery: hostVitals.onBattery }),
      ...metrics,
    },
  });
}

export async function recordWorkerVitalsIfPresentInTx(
  tx: Prisma.TransactionClient,
  hostVitals: HostVitals | undefined,
  now: Date,
): Promise<void> {
  if (hostVitals !== undefined) {
    await upsertWorkerVitalsInTx(tx, hostVitals, now);
  }
}

export async function listPrismaWorkerVitals(
  prisma: PrismaClient,
): Promise<WorkerVitalsRecord[]> {
  const rows = await prisma.workerVitals.findMany({
    orderBy: [{ observedAt: "desc" }, { machineId: "asc" }],
  });
  return rows.map((row) => toWorkerVitalsRecord(row));
}

export async function touchPrismaWorkerDispatchedAt(
  prisma: PrismaClient,
  machineId: string,
  dispatchedAt: Date,
): Promise<void> {
  await prisma.workerVitals.updateMany({
    where: { OR: [{ machineId }, { hostname: machineId }] },
    data: { lastDispatchedAt: dispatchedAt, updatedAt: dispatchedAt },
  });
}

export function createPrismaVitalsOperations(
  prisma: PrismaClient,
): Pick<AgentsRepository, "listWorkerVitals" | "touchWorkerDispatchedAt"> {
  return {
    listWorkerVitals: () => listPrismaWorkerVitals(prisma),
    touchWorkerDispatchedAt: (machineId, dispatchedAt) =>
      touchPrismaWorkerDispatchedAt(prisma, machineId, dispatchedAt),
  };
}
