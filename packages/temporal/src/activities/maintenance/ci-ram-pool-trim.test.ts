import { describe, expect, test } from "vitest";
import type {
  ZfsCollectorPod,
  ZfsCollectorPodCandidate,
} from "#activities/homelab/zfs-maintenance.ts";
import {
  observeRamPoolTrim,
  parseTrimStatus,
  requestRamPoolTrim,
  type CiRamPoolTrimDependencies,
} from "./ci-ram-pool-trim.ts";

const NOW = new Date("2026-12-09T12:00:00.000Z");
const ROUTE = {
  state: "ready",
  reason: "the RAM pool has room",
  poolGuid: "1234567890123456789",
  freeBytes: "15032385536",
  residentBytes: "9663676416",
  allocBytes: "6442450944",
  publishedAt: "1765281590",
};

function readyPod(node: string, pod: string): ZfsCollectorPodCandidate {
  return {
    metadata: { name: pod },
    spec: { nodeName: node },
    status: {
      phase: "Running",
      conditions: [{ type: "Ready", status: "True" }],
    },
  };
}

/** `zpool status -t` with the vdev's trim annotation. */
function status(annotation: string): string {
  return `  pool: zfspv-pool-ram
 state: ONLINE
config:

	NAME                         STATE     READ WRITE CKSUM
	zfspv-pool-ram               ONLINE       0     0     0
	  /var/mnt/ci-ram-pool/vdev  ONLINE       0     0     0  ${annotation}

errors: No known data errors
`;
}

const COMPLETED = status(
  "(100% trimmed, completed at Wed Dec  9 11:58:01 2026)",
);
const RUNNING = status("(37% trimmed, started at Wed Dec  9 11:59:30 2026)");
const SUSPENDED = status(
  "(37% trimmed, suspended, started at Wed Dec  9 11:59:30 2026)",
);

/** liskov's collector beside other nodes' collectors, one of them not Ready. */
function cluster(trimStatus: string) {
  const calls: { pod: ZfsCollectorPod; command: readonly string[] }[] = [];
  const dependencies: CiRamPoolTrimDependencies = {
    readRoute: async () => ({ ...ROUTE }),
    listCollectorPods: async () => [
      readyPod("torvalds", "zfs-zpool-collector-torvalds"),
      readyPod("liskov", "zfs-zpool-collector-liskov"),
      {
        metadata: { name: "zfs-zpool-collector-pending" },
        spec: { nodeName: "hopper" },
        status: { phase: "Pending" },
      },
    ],
    execInPod: async (pod, command) => {
      calls.push({ pod, command });
      return command[1] === "status" ? trimStatus : "";
    },
    now: () => NOW,
  };
  return { dependencies, calls };
}

describe("parseTrimStatus", () => {
  test.each([
    [RUNNING, "running"],
    [SUSPENDED, "suspended"],
    [COMPLETED, "idle"],
    [status("(untrimmed)"), "idle"],
  ] as const)("reads the vdev's trim state (%#)", (output, expected) => {
    expect(parseTrimStatus(output)).toBe(expected);
  });

  test("fails loudly on output it cannot read as idle", () => {
    expect(() => parseTrimStatus(status("(trim unsupported)"))).toThrow(
      "does not support trim",
    );
    expect(() => parseTrimStatus(status(""))).toThrow("printed no trim state");
    expect(() =>
      parseTrimStatus(COMPLETED.replace("pool: zfspv-pool-ram", "pool: tank")),
    ).toThrow("did not describe zfspv-pool-ram");
  });
});

describe("observeRamPoolTrim", () => {
  test("reads the trim state on liskov's collector only, then the route", async () => {
    const { dependencies, calls } = cluster(RUNNING);
    expect(await observeRamPoolTrim(dependencies)).toEqual({
      observedAt: NOW.toISOString(),
      route: {
        state: "ready",
        poolGuid: ROUTE.poolGuid,
        residentBytes: ROUTE.residentBytes,
        allocBytes: ROUTE.allocBytes,
        publishedAt: ROUTE.publishedAt,
      },
      trim: "running",
    });
    expect(calls).toEqual([
      {
        pod: { node: "liskov", pod: "zfs-zpool-collector-liskov" },
        command: ["zpool", "status", "-t", "zfspv-pool-ram"],
      },
    ]);
  });

  test("a missing route reads as empty fields", async () => {
    const { dependencies } = cluster(COMPLETED);
    dependencies.readRoute = async () => ({});
    const { route } = await observeRamPoolTrim(dependencies);
    expect(route).toEqual({
      state: undefined,
      poolGuid: undefined,
      residentBytes: undefined,
      allocBytes: undefined,
      publishedAt: undefined,
    });
  });

  test("fails without a Ready collector on liskov", async () => {
    const { dependencies, calls } = cluster(COMPLETED);
    dependencies.listCollectorPods = async () => [
      readyPod("torvalds", "zfs-zpool-collector-torvalds"),
    ];
    await expect(observeRamPoolTrim(dependencies)).rejects.toThrow(
      "No Running and Ready zfs-zpool-collector pods",
    );
    expect(calls).toEqual([]);
  });
});

describe("requestRamPoolTrim", () => {
  const LISKOV = { node: "liskov", pod: "zfs-zpool-collector-liskov" };

  test("starts a trim without waiting or forcing when none is running", async () => {
    const { dependencies, calls } = cluster(COMPLETED);
    expect(await requestRamPoolTrim(dependencies)).toBe("started");
    expect(calls).toEqual([
      { pod: LISKOV, command: ["zpool", "status", "-t", "zfspv-pool-ram"] },
      { pod: LISKOV, command: ["zpool", "trim", "zfspv-pool-ram"] },
    ]);
  });

  test.each([
    [RUNNING, "running"],
    [SUSPENDED, "suspended"],
  ] as const)(
    "leaves a running or suspended trim alone (%#)",
    async (output, outcome) => {
      const { dependencies, calls } = cluster(output);
      expect(await requestRamPoolTrim(dependencies)).toBe(outcome);
      expect(calls.map((call) => call.command)).toEqual([
        ["zpool", "status", "-t", "zfspv-pool-ram"],
      ]);
    },
  );
});
