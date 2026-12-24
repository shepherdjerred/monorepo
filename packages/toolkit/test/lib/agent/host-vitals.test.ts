import type os from "node:os";
import { describe, expect, test } from "vitest";
import { HostVitalsSchema } from "@shepherdjerred/agent-identity/schema";
import {
  createHostVitalsSampler,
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
      },
    });

    expect(HostVitalsSchema.parse(sample.vitals)).toEqual({
      machineId: "broken-host",
      platform: "darwin",
      cpuUtilPct: 0,
      cpuCores: 1,
      memoryUsedPct: 0,
      freeMemoryMb: 0,
      onBattery: null,
      observedAt: "2026-12-22T12:00:00.000Z",
    });
  });
});
