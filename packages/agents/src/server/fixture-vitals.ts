import type { AgentsRepository } from "#infrastructure/repository.ts";

export async function seedWorkerVitals(
  repository: AgentsRepository,
  times: {
    readonly now: Date;
    readonly twoMinutesAgo: Date;
  },
): Promise<void> {
  await repository.heartbeatBatch(
    {
      entries: [],
      hostVitals: {
        machineId: "karpathy-linux",
        hostname: "karpathy",
        platform: "linux",
        cpuUtilPct: 34.5,
        cpuCores: 16,
        memoryUsedPct: 48.2,
        freeMemoryMb: 33_120,
        memoryPressure: null,
        onBattery: false,
        observedAt: times.now.toISOString(),
      },
      source: "herdr-daemon",
      observedAt: times.now.toISOString(),
    },
    times.now,
  );
  await repository.heartbeatBatch(
    {
      entries: [],
      hostVitals: {
        machineId: "macbook-pro-m4",
        hostname: "macbook",
        platform: "darwin",
        cpuUtilPct: 18.2,
        cpuCores: 14,
        memoryUsedPct: 61.5,
        freeMemoryMb: 18_432,
        memoryPressure: "warn",
        onBattery: true,
        observedAt: times.twoMinutesAgo.toISOString(),
      },
      source: "herdr-daemon",
      observedAt: times.twoMinutesAgo.toISOString(),
    },
    times.twoMinutesAgo,
  );
}
