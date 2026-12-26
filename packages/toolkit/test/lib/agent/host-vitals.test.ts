import type os from "node:os";
import { describe, expect, test } from "vitest";
import { HostVitalsSchema } from "@shepherdjerred/agent-identity/schema";
import {
  computeIowaitPct,
  parseDarwinDfOutput,
  parseLinuxProcStatIowait,
  parsePosixDfOutput,
  parseProcessCountOutput,
  parseWindowsDiskOutput,
} from "#lib/agent/daemon/host-vitals-probes.ts";
import {
  createHostVitalsSampler,
  parseDarwinMemoryStatus,
  parsePmsetBatteryOutput,
  sampleHostVitals,
  sumCpuTimes,
} from "#lib/agent/daemon/host-vitals.ts";

function fakeCpu(
  times: Partial<os.CpuInfo["times"]> & { idle: number; user: number },
): os.CpuInfo {
  return {
    model: "Fake CPU",
    speed: 3000,
    times: {
      user: times.user,
      nice: times.nice ?? 0,
      sys: times.sys ?? 0,
      idle: times.idle,
      irq: times.irq ?? 0,
    },
  };
}

describe("host-vitals", () => {
  test("parsePmsetBatteryOutput distinguishes AC, Battery, and unknown output", () => {
    expect(
      parsePmsetBatteryOutput(
        "Now drawing from 'Battery Power'\n -InternalBattery-0 82%; discharging",
      ),
    ).toBe(true);
    expect(
      parsePmsetBatteryOutput(
        "Now drawing from 'AC Power'\n -InternalBattery-0 100%; charged",
      ),
    ).toBe(false);
    expect(parsePmsetBatteryOutput("No battery info")).toBeNull();
  });

  test("sumCpuTimes sums idle and total ticks across cores", () => {
    const cpus = [
      fakeCpu({ user: 100, sys: 50, idle: 350 }),
      fakeCpu({ user: 200, nice: 10, sys: 40, idle: 250, irq: 0 }),
    ];
    expect(sumCpuTimes(cpus)).toEqual({ idle: 600, total: 1000 });
  });

  test("falls back to clamped loadavg on Unix first tick and 0 on Windows first tick", () => {
    const now = new Date("2026-12-22T12:00:00.000Z");
    const cpus = [
      fakeCpu({ user: 100, idle: 900 }),
      fakeCpu({ user: 100, idle: 900 }),
      fakeCpu({ user: 100, idle: 900 }),
      fakeCpu({ user: 100, idle: 900 }),
    ];

    const unixSample = sampleHostVitals({
      machineId: "karpathy",
      hostname: "karpathy.local",
      platform: "linux",
      now,
      probes: {
        cpus: () => cpus,
        loadavg: () => [2, 1.5, 1],
        totalmem: () => 16 * 1024 * 1024 * 1024,
        freemem: () => 4 * 1024 * 1024 * 1024,
        probeOnBattery: () => null,
        probeDisk: () => null,
        probeProcessCount: () => null,
        probeLinuxIowait: () => null,
      },
    });
    expect(HostVitalsSchema.parse(unixSample.vitals)).toEqual({
      machineId: "karpathy",
      hostname: "karpathy.local",
      platform: "linux",
      cpuUtilPct: 50,
      cpuCores: 4,
      memoryUsedPct: 75,
      freeMemoryMb: 4096,
      memoryPressure: null,
      loadAvg1m: 2,
      iowaitPct: null,
      diskUsedPct: null,
      diskFreeGb: null,
      inodeUsedPct: null,
      processCount: null,
      onBattery: null,
      observedAt: "2026-12-22T12:00:00.000Z",
    });

    const clampedSample = sampleHostVitals({
      machineId: "karpathy",
      platform: "darwin",
      now,
      probes: {
        cpus: () => cpus,
        loadavg: () => [12, 8, 4],
        totalmem: () => 8 * 1024 * 1024 * 1024,
        freemem: () => 2 * 1024 * 1024 * 1024,
        probeOnBattery: () => true,
        probeDarwinMemory: () => null,
      },
    });
    expect(clampedSample.vitals.cpuUtilPct).toBe(100);
    expect(clampedSample.vitals.onBattery).toBe(true);

    const windowsSample = sampleHostVitals({
      machineId: "desktop",
      platform: "win32",
      now,
      probes: {
        cpus: () => cpus,
        loadavg: () => [4, 4, 4],
        totalmem: () => 32 * 1024 * 1024 * 1024,
        freemem: () => 16 * 1024 * 1024 * 1024,
      },
    });
    expect(windowsSample.vitals.cpuUtilPct).toBe(0);
    expect(windowsSample.vitals.onBattery).toBeNull();
  });

  test("computes normalized CPU utilization from tick deltas across samples", () => {
    const now1 = new Date("2026-12-22T12:00:00.000Z");
    const now2 = new Date("2026-12-22T12:00:20.000Z");

    const tick1 = sampleHostVitals({
      machineId: "macbook",
      platform: "darwin",
      now: now1,
      probes: {
        cpus: () => [
          fakeCpu({ user: 500, idle: 500 }),
          fakeCpu({ user: 500, idle: 500 }),
        ],
        loadavg: () => [0, 0, 0],
        totalmem: () => 1024 * 1024 * 1024,
        freemem: () => 512 * 1024 * 1024,
        probeOnBattery: () => false,
        probeDarwinMemory: () => null,
      },
    });

    // Delta: total +1000, idle +300 -> 70% busy
    const tick2 = sampleHostVitals({
      machineId: "macbook",
      platform: "darwin",
      now: now2,
      prevCpuTimes: tick1.cpuTimes,
      probes: {
        cpus: () => [
          fakeCpu({ user: 850, idle: 650 }),
          fakeCpu({ user: 850, idle: 650 }),
        ],
        loadavg: () => [0, 0, 0],
        totalmem: () => 1024 * 1024 * 1024,
        freemem: () => 256 * 1024 * 1024,
        probeOnBattery: () => false,
        probeDarwinMemory: () => null,
      },
    });

    expect(tick2.vitals.cpuUtilPct).toBe(70);
    expect(tick2.vitals.memoryUsedPct).toBe(75);
    expect(tick2.vitals.freeMemoryMb).toBe(256);
    expect(tick2.vitals.onBattery).toBe(false);
  });

  test("createHostVitalsSampler retains cpuTimes across invocations", () => {
    let call = 0;
    const sampler = createHostVitalsSampler({
      cpus: () => {
        call += 1;
        return call === 1
          ? [fakeCpu({ user: 100, idle: 900 })]
          : [fakeCpu({ user: 300, idle: 1700 })];
      },
      loadavg: () => [0, 0, 0],
      totalmem: () => 1024 * 1024 * 1024,
      freemem: () => 512 * 1024 * 1024,
      probeOnBattery: () => null,
    });

    const first = sampler({
      machineId: "jobs",
      platform: "linux",
      now: new Date("2026-12-22T12:00:00.000Z"),
    });
    const second = sampler({
      machineId: "jobs",
      platform: "linux",
      now: new Date("2026-12-22T12:00:20.000Z"),
    });
    expect(first.cpuUtilPct).toBe(0);
    // Delta: total +1000, idle +800 -> 20% busy
    expect(second.cpuUtilPct).toBe(20);
  });
});

test("never throws when system probes fail and produces schema-valid vitals", () => {
  const sample = sampleHostVitals({
    machineId: "broken-host",
    platform: "darwin",
    now: new Date("2026-12-22T12:00:00.000Z"),
    probes: {
      cpus: () => {
        throw new Error("cpus failed");
      },
      loadavg: () => {
        throw new Error("loadavg failed");
      },
      totalmem: () => {
        throw new Error("totalmem failed");
      },
      freemem: () => {
        throw new Error("freemem failed");
      },
      probeOnBattery: () => {
        throw new Error("pmset failed");
      },
      probeDarwinMemory: () => {
        throw new Error("sysctl failed");
      },
      probeDisk: () => {
        throw new Error("df failed");
      },
      probeProcessCount: () => {
        throw new Error("ps failed");
      },
      probeLinuxIowait: () => {
        throw new Error("proc failed");
      },
    },
  });

  expect(HostVitalsSchema.parse(sample.vitals)).toEqual({
    machineId: "broken-host",
    platform: "darwin",
    cpuUtilPct: 0,
    cpuCores: 1,
    memoryUsedPct: 0,
    freeMemoryMb: 0,
    memoryPressure: null,
    loadAvg1m: null,
    iowaitPct: null,
    diskUsedPct: null,
    diskFreeGb: null,
    inodeUsedPct: null,
    processCount: null,
    onBattery: null,
    observedAt: "2026-12-22T12:00:00.000Z",
  });
});

function sampleMemory(
  platform: string,
  probeDarwinMemory: () => ReturnType<typeof parseDarwinMemoryStatus>,
) {
  const { vitals } = sampleHostVitals({
    machineId: "karpathy",
    platform,
    probes: {
      totalmem: () => 128 * 1024 * 1024 * 1024,
      // 70% "used", most of it reclaimable cache.
      freemem: () => 0.3 * 128 * 1024 * 1024 * 1024,
      probeOnBattery: () => null,
      probeDarwinMemory,
    },
  });
  const { memoryUsedPct, freeMemoryMb, memoryPressure } =
    HostVitalsSchema.parse(vitals);
  return { memoryUsedPct, freeMemoryMb, memoryPressure };
}

describe("macOS memory", () => {
  test.each([
    ["77\n1\n", { availablePct: 77, pressure: "normal" }],
    ["12\n2\n", { availablePct: 12, pressure: "warn" }],
    ["3\n4\n", { availablePct: 3, pressure: "critical" }],
    ["50\n9\n", { availablePct: 50, pressure: null }],
    ["", null],
    ["77\n", null],
    ["77\n1\n1\n", null],
    ["101\n1\n", null],
    ["-5\n1\n", null],
    ["n/a\n1\n", null],
  ])("parses the macOS memory status %j", (output, expected) => {
    expect(parseDarwinMemoryStatus(output)).toEqual(expected);
  });

  test("macOS memory comes from the kernel level, not os.freemem", () => {
    expect(
      sampleMemory("darwin", () => ({ availablePct: 77, pressure: "normal" })),
    ).toEqual({
      memoryUsedPct: 23,
      freeMemoryMb: 100_925,
      memoryPressure: "normal",
    });
  });

  test("a failed macOS probe overstates use from os.freemem with unknown pressure", () => {
    const fallback = {
      memoryUsedPct: 70,
      freeMemoryMb: 39_321,
      memoryPressure: null,
    };
    expect(sampleMemory("darwin", () => null)).toEqual(fallback);
    expect(
      sampleMemory("darwin", () => {
        throw new Error("sysctl missing");
      }),
    ).toEqual(fallback);
  });

  test("other platforms never run the macOS probe", () => {
    expect(
      sampleMemory("linux", () => {
        throw new Error("must not run");
      }).memoryPressure,
    ).toBeNull();
  });

  test.skipIf(process.platform !== "darwin")(
    "reads the real macOS memory status",
    () => {
      const { vitals } = sampleHostVitals({ machineId: "local" });
      expect(["normal", "warn", "critical"]).toContain(vitals.memoryPressure);
      expect(vitals.memoryUsedPct).toBeGreaterThan(0);
    },
  );
});

describe("extended host vitals probes", () => {
  test("parses macOS df -k output for disk %, free GB, and inode %", () => {
    const out = [
      "Filesystem   1024-blocks      Used Available Capacity  iused     ifree %iused  Mounted on",
      "/dev/disk3s1   971298980 930988572  12262112    99% 35946207 122621120   23%   /System/Volumes/Data",
    ].join("\n");
    expect(parseDarwinDfOutput(out)).toEqual({
      diskUsedPct: 99,
      diskFreeGb: 11.7,
      inodeUsedPct: 23,
    });
  });

  test("parses Linux df -kP and df -iP output", () => {
    const bytes = [
      "Filesystem     1024-blocks      Used Available Capacity Mounted on",
      "/dev/nvme0n1p2   500000000 200000000 300000000      40% /",
    ].join("\n");
    const inodes = [
      "Filesystem       Inodes   IUsed    IFree IUse% Mounted on",
      "/dev/nvme0n1p2 32000000 3200000 28800000   10% /",
    ].join("\n");
    expect(parsePosixDfOutput(bytes, inodes)).toEqual({
      diskUsedPct: 40,
      diskFreeGb: 286.1,
      inodeUsedPct: 10,
    });
  });

  test("parses Windows Get-PSDrive JSON output", () => {
    const gib = 1024 ** 3;
    expect(
      parseWindowsDiskOutput(
        JSON.stringify({ Used: 300 * gib, Free: 700 * gib }),
      ),
    ).toEqual({
      diskUsedPct: 30,
      diskFreeGb: 700,
      inodeUsedPct: null,
    });
  });

  test("parses Linux /proc/stat iowait and computes delta percentage", () => {
    const a = parseLinuxProcStatIowait("cpu  100 0 100 700 100 0 0 0 0 0\n");
    const b = parseLinuxProcStatIowait("cpu  120 0 120 735 125 0 0 0 0 0\n");
    expect(a).toEqual({ iowait: 100, total: 1000 });
    expect(b).toEqual({ iowait: 125, total: 1100 });
    expect(computeIowaitPct(a ?? undefined, b)).toBe(25);
  });

  test("counts process lines from ps output", () => {
    expect(parseProcessCountOutput("  1\n 42\n1099\n")).toBe(3);
    expect(parseProcessCountOutput("")).toBeNull();
  });
});
