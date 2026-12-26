import { expect, test } from "vitest";
import {
  allAtLimit,
  leastBusy,
  machineHealth,
  machineLoads,
} from "../../private_dot_config/herdr-app/mods/my-spaces/initiator.js";

const NOW = Date.parse("2026-12-25T20:00:00Z");
const secondsAgo = (seconds: number) =>
  new Date(NOW - seconds * 1000).toISOString();

function worker(id: string, cpu: number | null, memory: number | null) {
  return {
    id,
    label: id,
    online: true,
    saturated: false,
    cpuUtilPct: cpu,
    memoryUsedPct: memory,
    memoryPressure: "normal",
    vitalsObservedAt: secondsAgo(15),
  };
}

const TITLES = ["MacBook", "Karpathy", "Windows"];

test("a machine without a current reading has no load, never zero", () => {
  const loads = machineLoads(
    [
      worker("karpathy", 34, 27),
      worker("desktop", null, null),
      { ...worker("macbook", 5, 5), vitalsObservedAt: secondsAgo(121) },
    ],
    NOW,
    NOW,
  );
  expect(Object.keys(loads)).toEqual(["Karpathy"]);
  expect(loads["Karpathy"]).toMatchObject({ cpu: 34, memory: 27 });
  expect(
    machineLoads([{ ...worker("macbook", 5, 5), online: false }], NOW, NOW),
  ).toEqual({});
  expect(machineLoads(undefined, NOW, NOW)).toEqual({});
});

test("a server that sends no reading time is judged by when it was asked", () => {
  const { vitalsObservedAt: _observedAt, ...plain } = worker(
    "karpathy",
    34,
    27,
  );
  expect(machineLoads([plain], NOW - 60_000, NOW)).toHaveProperty("Karpathy");
  expect(machineLoads([plain], NOW - 180_000, NOW)).toEqual({});
});

test("the least busy machine has the most room in its fuller resource", () => {
  const pick = (...workers: ReturnType<typeof worker>[]) =>
    leastBusy(TITLES, machineLoads(workers, NOW, NOW));
  expect(pick(worker("karpathy", 5, 80), worker("macbook", 50, 50))).toBe(
    "MacBook",
  );
  // One reading alone compares with nothing.
  expect(pick(worker("karpathy", 5, 5))).toBeNull();
  expect(
    pick(worker("karpathy", 5, 5), worker("desktop", null, null)),
  ).toBeNull();
  // Pressure or saturation rules a machine out however low its figures are.
  expect(
    pick(
      { ...worker("karpathy", 5, 5), memoryPressure: "warn" },
      { ...worker("desktop", 10, 10), saturated: true },
      worker("macbook", 60, 60),
    ),
  ).toBe("MacBook");
  // A disconnected machine is not offered.
  expect(
    leastBusy(
      ["Karpathy", "Windows"],
      machineLoads(
        [
          worker("macbook", 1, 1),
          worker("karpathy", 40, 40),
          worker("desktop", 60, 60),
        ],
        NOW,
        NOW,
      ),
    ),
  ).toBe("Karpathy");
});

test("a space hides with its antigravity chat's own pool", () => {
  const space = { tabs: [{ id: "tb1" }] };
  const panes = [
    {
      tab: "tb1",
      terminal: "t1",
      app: "antigravity",
      program: { agent: true },
    },
  ];
  const limits = { "antigravity-3p": { reason: "filtered" } };
  const hidden = (pools: Record<string, string>) =>
    allAtLimit(space, panes, { argvOf: new Map(), pools }, limits);
  expect(hidden({ t1: "antigravity-3p" })).toBe(true);
  expect(hidden({ t1: "antigravity-gemini" })).toBe(false);
  expect(hidden({})).toBe(false);
});

test("machineHealth flags disk, inode, iowait, load, and process concerns and excludes critical hosts from leastBusy", () => {
  const loads = machineLoads(
    [
      {
        ...worker("macbook", 20, 15),
        cpuCores: 14,
        diskUsedPct: 99,
        diskFreeGb: 11.7,
        inodeUsedPct: 23,
        processCount: 1148,
      },
      {
        ...worker("karpathy", 30, 25),
        cpuCores: 16,
        diskUsedPct: 55,
        diskFreeGb: 200,
        inodeUsedPct: 12,
        iowaitPct: 24,
        processCount: 450,
      },
      {
        ...worker("desktop", 45, 40),
        cpuCores: 16,
        diskUsedPct: 40,
        diskFreeGb: 500,
        processCount: 300,
      },
    ],
    NOW,
    NOW,
  );
  expect(machineHealth(loads["MacBook"])).toMatchObject({
    level: "critical",
    badge: "Disk 99%",
  });
  expect(machineHealth(loads["Karpathy"])).toMatchObject({
    level: "warn",
    badge: "IO 24%",
  });
  expect(machineHealth(loads["Windows"])).toMatchObject({
    level: "ok",
    badge: null,
  });
  // MacBook has lower CPU/Mem than Windows, but 99% disk rules it out.
  expect(leastBusy(["MacBook", "Windows"], loads)).toBe("Windows");
});

test("high CPU/Mem sets health level without repeating CPU/Mem in the badge pill", () => {
  const loads = machineLoads([worker("karpathy", 92, 6)], NOW, NOW);
  expect(machineHealth(loads["Karpathy"])).toMatchObject({
    level: "critical",
    badge: null,
    reasons: ["CPU 92%"],
  });
});
