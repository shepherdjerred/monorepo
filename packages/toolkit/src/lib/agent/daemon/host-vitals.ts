import os from "node:os";
import type {
  HostVitals,
  MemoryPressure,
} from "@shepherdjerred/agent-identity/schema";
import { nonEmpty } from "#lib/agent/identity-subagent.ts";
import {
  computeIowaitPct,
  defaultProbeDisk,
  defaultProbeLinuxIowait,
  defaultProbeProcessCount,
  type DiskStats,
  type LinuxIowaitSnapshot,
} from "./host-vitals-probes.ts";

const BYTES_PER_MB = 1024 * 1024;
const MAX_CPU_CORES = 1024;
const BATTERY_PROBE_TIMEOUT_MS = 1000;
const MEMORY_PROBE_TIMEOUT_MS = 1000;

/** `kern.memorystatus_vm_pressure_level` values. */
const DARWIN_MEMORY_PRESSURES: ReadonlyMap<string, MemoryPressure> = new Map([
  ["1", "normal"],
  ["2", "warn"],
  ["4", "critical"],
]);

export type DarwinMemoryStatus = {
  /** Percent of RAM the kernel can still hand out, counting reclaimable cache. */
  readonly availablePct: number;
  readonly pressure: MemoryPressure | null;
};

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
  readonly probeDarwinMemory?: (() => DarwinMemoryStatus | null) | undefined;
  readonly probeDisk?: ((platform: string) => DiskStats | null) | undefined;
  readonly probeProcessCount?:
    | ((platform: string) => number | null)
    | undefined;
  readonly probeLinuxIowait?:
    | ((platform: string) => LinuxIowaitSnapshot | null)
    | undefined;
};

export type SampleHostVitalsInput = {
  readonly machineId: string;
  readonly hostname?: string | undefined;
  readonly platform?: string | undefined;
  readonly now?: Date | undefined;
  readonly prevCpuTimes?: CpuTimesSnapshot | undefined;
  readonly prevIowait?: LinuxIowaitSnapshot | undefined;
  readonly probes?: HostVitalsProbeDeps | undefined;
};

export type HostVitalsSample = {
  readonly vitals: HostVitals;
  readonly cpuTimes: CpuTimesSnapshot;
  readonly iowaitSnapshot: LinuxIowaitSnapshot | null;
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

/**
 * Parses `sysctl -n kern.memorystatus_level kern.memorystatus_vm_pressure_level`,
 * which prints one value per line.
 */
export function parseDarwinMemoryStatus(
  output: string,
): DarwinMemoryStatus | null {
  const [level, pressure, ...rest] = output.trim().split(/\s+/u);
  if (level === undefined || pressure === undefined || rest.length > 0) {
    return null;
  }
  if (!/^\d{1,3}$/u.test(level) || Number(level) > 100) return null;
  return {
    availablePct: Number(level),
    pressure: DARWIN_MEMORY_PRESSURES.get(pressure) ?? null,
  };
}

function defaultProbeDarwinMemory(): DarwinMemoryStatus | null {
  const result = Bun.spawnSync(
    [
      "sysctl",
      "-n",
      "kern.memorystatus_level",
      "kern.memorystatus_vm_pressure_level",
    ],
    {
      stdout: "pipe",
      stderr: "ignore",
      timeout: MEMORY_PROBE_TIMEOUT_MS,
      windowsHide: true,
    },
  );
  if (result.exitCode !== 0) return null;
  return parseDarwinMemoryStatus(result.stdout.toString());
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

/**
 * macOS keeps RAM full of reclaimable cache, which `os.freemem` counts as used,
 * so the kernel's own availability level is used there instead.
 *
 * If that probe fails, `os.freemem` still stands in: it can only overstate use,
 * which at worst withholds dispatch for a tick, whereas the zero an unreadable
 * host reports would attract work to a machine that may be full. Null pressure
 * marks the reading as unconfirmed.
 */
function resolveMemoryStats(
  platform: string,
  probes: {
    readonly totalmem: () => number;
    readonly freemem: () => number;
    readonly probeDarwinMemory: () => DarwinMemoryStatus | null;
  },
): {
  readonly memoryUsedPct: number;
  readonly freeMemoryMb: number;
  readonly memoryPressure: MemoryPressure | null;
} {
  const status =
    platform === "darwin" ? readSafely(probes.probeDarwinMemory, null) : null;
  const freemem =
    status === null
      ? probes.freemem
      : () => (probes.totalmem() * status.availablePct) / 100;
  return {
    ...computeMemoryStats(probes.totalmem, freemem),
    memoryPressure: status?.pressure ?? null,
  };
}

function readSafely<T>(fn: () => T, fallback: T): T {
  try {
    return fn();
  } catch {
    return fallback;
  }
}

const DEFAULT_PROBES = {
  cpus: () => os.cpus(),
  loadavg: () => os.loadavg(),
  totalmem: () => os.totalmem(),
  freemem: () => os.freemem(),
  probeOnBattery: defaultProbeOnBattery,
  probeDarwinMemory: defaultProbeDarwinMemory,
  probeDisk: defaultProbeDisk,
  probeProcessCount: defaultProbeProcessCount,
  probeLinuxIowait: defaultProbeLinuxIowait,
};

function resolveCoreProbes(probes: HostVitalsProbeDeps) {
  return {
    cpus: probes.cpus ?? DEFAULT_PROBES.cpus,
    loadavg: probes.loadavg ?? DEFAULT_PROBES.loadavg,
    totalmem: probes.totalmem ?? DEFAULT_PROBES.totalmem,
    freemem: probes.freemem ?? DEFAULT_PROBES.freemem,
  };
}

function resolveExtendedProbes(probes: HostVitalsProbeDeps) {
  return {
    probeOnBattery: probes.probeOnBattery ?? DEFAULT_PROBES.probeOnBattery,
    probeDarwinMemory:
      probes.probeDarwinMemory ?? DEFAULT_PROBES.probeDarwinMemory,
    probeDisk: probes.probeDisk ?? DEFAULT_PROBES.probeDisk,
    probeProcessCount:
      probes.probeProcessCount ?? DEFAULT_PROBES.probeProcessCount,
    probeLinuxIowait:
      probes.probeLinuxIowait ?? DEFAULT_PROBES.probeLinuxIowait,
  };
}

function resolveProbes(probes: HostVitalsProbeDeps | undefined) {
  if (probes === undefined) return DEFAULT_PROBES;
  return {
    ...resolveCoreProbes(probes),
    ...resolveExtendedProbes(probes),
  };
}

function readLoadAvg1m(
  platform: string,
  loadavgFn: () => readonly number[],
): number | null {
  if (platform === "win32") return null;
  return readSafely(() => {
    const val = loadavgFn()[0];
    return typeof val === "number" && Number.isFinite(val) && val >= 0
      ? roundTenth(val)
      : null;
  }, null);
}

function sampleExtendedVitals(
  platform: string,
  probes: ReturnType<typeof resolveProbes>,
  prevIowait: LinuxIowaitSnapshot | undefined,
) {
  const loadAvg1m = readLoadAvg1m(platform, probes.loadavg);
  const disk = readSafely(() => probes.probeDisk(platform), null);
  const processCount = readSafely(
    () => probes.probeProcessCount(platform),
    null,
  );
  const iowaitSnapshot = readSafely(
    () => probes.probeLinuxIowait(platform),
    null,
  );
  const iowaitPct = computeIowaitPct(prevIowait, iowaitSnapshot);
  return {
    fields: {
      loadAvg1m,
      iowaitPct,
      diskUsedPct: disk?.diskUsedPct ?? null,
      diskFreeGb: disk?.diskFreeGb ?? null,
      inodeUsedPct: disk?.inodeUsedPct ?? null,
      processCount,
    },
    iowaitSnapshot,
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

  const cpus = readSafely(() => probes.cpus(), []);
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
  const memory = resolveMemoryStats(effectivePlatform, probes);
  const onBattery = readSafely(
    () => probes.probeOnBattery(effectivePlatform),
    null,
  );
  const extended = sampleExtendedVitals(
    effectivePlatform,
    probes,
    input.prevIowait,
  );

  return {
    vitals: {
      machineId,
      ...(hostname === undefined ? {} : { hostname }),
      ...(platform === undefined ? {} : { platform }),
      cpuUtilPct,
      cpuCores,
      ...memory,
      ...extended.fields,
      onBattery,
      observedAt,
    },
    cpuTimes,
    iowaitSnapshot: extended.iowaitSnapshot,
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
  let prevIowait: LinuxIowaitSnapshot | undefined;
  return (input) => {
    const sample = sampleHostVitals({
      ...input,
      prevCpuTimes,
      prevIowait,
      probes,
    });
    prevCpuTimes = sample.cpuTimes;
    prevIowait = sample.iowaitSnapshot ?? undefined;
    return sample.vitals;
  };
}
