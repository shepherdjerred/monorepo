import os from "node:os";
import type { HostVitals } from "@shepherdjerred/agent-identity/schema";
import { nonEmpty } from "#lib/agent/identity-subagent.ts";

const BYTES_PER_MB = 1024 * 1024;
const MAX_CPU_CORES = 1024;
const BATTERY_PROBE_TIMEOUT_MS = 1000;

export type CpuTimesSnapshot = {
  readonly idle: number;
  readonly total: number;
};

export type HostVitalsProbeDeps = {
  readonly cpus?: (() => readonly os.CpuInfo[]) | undefined;
  readonly loadavg?: (() => readonly number[]) | undefined;
  readonly totalmem?: (() => number) | undefined;
  readonly freemem?: (() => number) | undefined;
  readonly probeOnBattery?: ((platform: string) => boolean | null) | undefined;
};

export type SampleHostVitalsInput = {
  readonly machineId: string;
  readonly hostname?: string | undefined;
  readonly platform?: string | undefined;
  readonly now?: Date | undefined;
  readonly prevCpuTimes?: CpuTimesSnapshot | undefined;
  readonly probes?: HostVitalsProbeDeps | undefined;
};

export type HostVitalsSample = {
  readonly vitals: HostVitals;
  readonly cpuTimes: CpuTimesSnapshot;
};

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function roundTenth(value: number): number {
  return Math.round(value * 10) / 10;
}

export function sumCpuTimes(cpus: readonly os.CpuInfo[]): CpuTimesSnapshot {
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    const { user, nice, sys, idle: cpuIdle, irq } = cpu.times;
    idle += cpuIdle;
    total += user + nice + sys + cpuIdle + irq;
  }
  return { idle, total };
}

export function parsePmsetBatteryOutput(output: string): boolean | null {
  if (output.includes("Battery Power")) return true;
  if (output.includes("AC Power")) return false;
  return null;
}

function defaultProbeOnBattery(platform: string): boolean | null {
  if (platform !== "darwin") return null;
  try {
    const result = Bun.spawnSync(["pmset", "-g", "batt"], {
      stdout: "pipe",
      stderr: "ignore",
      timeout: BATTERY_PROBE_TIMEOUT_MS,
      windowsHide: true,
    });
    if (result.exitCode !== 0) return null;
    return parsePmsetBatteryOutput(result.stdout.toString());
  } catch {
    return null;
  }
}

function computeFallbackCpuPct(
  platform: string,
  cpuCores: number,
  loadavgFn: () => readonly number[],
): number {
  if (platform === "win32") return 0;
  try {
    const load1m = loadavgFn()[0] ?? 0;
    if (!Number.isFinite(load1m) || load1m <= 0) return 0;
    return roundTenth(clamp((load1m / cpuCores) * 100, 0, 100));
  } catch {
    return 0;
  }
}

function computeCpuUtilPct(params: {
  readonly prevCpuTimes: CpuTimesSnapshot | undefined;
  readonly currCpuTimes: CpuTimesSnapshot;
  readonly platform: string;
  readonly cpuCores: number;
  readonly loadavgFn: () => readonly number[];
}): number {
  const { prevCpuTimes, currCpuTimes, platform, cpuCores, loadavgFn } = params;
  if (prevCpuTimes !== undefined) {
    const totalDelta = currCpuTimes.total - prevCpuTimes.total;
    const idleDelta = currCpuTimes.idle - prevCpuTimes.idle;
    if (totalDelta > 0) {
      const busy = Math.max(0, totalDelta - Math.max(0, idleDelta));
      return roundTenth(clamp((busy / totalDelta) * 100, 0, 100));
    }
  }
  return computeFallbackCpuPct(platform, cpuCores, loadavgFn);
}

function computeMemoryStats(
  totalmemFn: () => number,
  freememFn: () => number,
): { readonly memoryUsedPct: number; readonly freeMemoryMb: number } {
  try {
    const total = totalmemFn();
    const free = Math.max(0, freememFn());
    if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(free)) {
      return { memoryUsedPct: 0, freeMemoryMb: 0 };
    }
    const clampedFree = Math.min(free, total);
    const memoryUsedPct = roundTenth(
      clamp(((total - clampedFree) / total) * 100, 0, 100),
    );
    const freeMemoryMb = Math.max(0, Math.floor(clampedFree / BYTES_PER_MB));
    return { memoryUsedPct, freeMemoryMb };
  } catch {
    return { memoryUsedPct: 0, freeMemoryMb: 0 };
  }
}

function readCpusSafely(
  cpusFn: () => readonly os.CpuInfo[],
): readonly os.CpuInfo[] {
  try {
    return cpusFn();
  } catch {
    return [];
  }
}

function readBatterySafely(
  probeOnBattery: (platform: string) => boolean | null,
  platform: string,
): boolean | null {
  try {
    return probeOnBattery(platform);
  } catch {
    return null;
  }
}

const DEFAULT_PROBES = {
  cpus: () => os.cpus(),
  loadavg: () => os.loadavg(),
  totalmem: () => os.totalmem(),
  freemem: () => os.freemem(),
  probeOnBattery: defaultProbeOnBattery,
};

function resolveProbes(probes: HostVitalsProbeDeps | undefined) {
  return {
    cpus: probes?.cpus ?? DEFAULT_PROBES.cpus,
    loadavg: probes?.loadavg ?? DEFAULT_PROBES.loadavg,
    totalmem: probes?.totalmem ?? DEFAULT_PROBES.totalmem,
    freemem: probes?.freemem ?? DEFAULT_PROBES.freemem,
    probeOnBattery: probes?.probeOnBattery ?? DEFAULT_PROBES.probeOnBattery,
  };
}

export function sampleHostVitals(
  input: SampleHostVitalsInput,
): HostVitalsSample {
  const machineId = nonEmpty(input.machineId)?.slice(0, 200) ?? "unknown";
  const hostname = nonEmpty(input.hostname)?.slice(0, 200);
  const platform = nonEmpty(input.platform ?? process.platform)?.slice(0, 100);
  const effectivePlatform = platform ?? process.platform;
  const observedAt = (input.now ?? new Date()).toISOString();
  const probes = resolveProbes(input.probes);

  const cpus = readCpusSafely(probes.cpus);
  const cpuCores = Math.min(
    MAX_CPU_CORES,
    Math.max(1, Math.trunc(cpus.length || 1)),
  );
  const cpuTimes = sumCpuTimes(cpus);
  const cpuUtilPct = computeCpuUtilPct({
    prevCpuTimes: input.prevCpuTimes,
    currCpuTimes: cpuTimes,
    platform: effectivePlatform,
    cpuCores,
    loadavgFn: probes.loadavg,
  });
  const { memoryUsedPct, freeMemoryMb } = computeMemoryStats(
    probes.totalmem,
    probes.freemem,
  );
  const onBattery = readBatterySafely(probes.probeOnBattery, effectivePlatform);

  return {
    vitals: {
      machineId,
      ...(hostname === undefined ? {} : { hostname }),
      ...(platform === undefined ? {} : { platform }),
      cpuUtilPct,
      cpuCores,
      memoryUsedPct,
      freeMemoryMb,
      onBattery,
      observedAt,
    },
    cpuTimes,
  };
}

export function createHostVitalsSampler(
  probes?: HostVitalsProbeDeps,
): (input: {
  readonly machineId: string;
  readonly hostname?: string | undefined;
  readonly platform?: string | undefined;
  readonly now?: Date | undefined;
}) => HostVitals {
  let prevCpuTimes: CpuTimesSnapshot | undefined;
  return (input) => {
    const sample = sampleHostVitals({
      ...input,
      prevCpuTimes,
      probes,
    });
    prevCpuTimes = sample.cpuTimes;
    return sample.vitals;
  };
}
