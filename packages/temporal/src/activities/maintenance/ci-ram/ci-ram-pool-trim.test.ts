import { describe, expect, test } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type {
  ZfsCollectorPod,
  ZfsCollectorPodCandidate,
} from "#activities/homelab/zfs-maintenance.ts";
import {
  observeRamPoolTrim,
  parseTrimStatus,
  requestRamPoolTrim,
  sampleRamPoolTrim,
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
      return command[1] === "status" ||
        command[3] === "ci-ram-pool-observe-trim"
        ? trimStatus
        : "";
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
        command: [
          "sh",
          "-c",
          expect.stringContaining("zpool list -H -o name"),
          "ci-ram-pool-observe-trim",
          "zfspv-pool-ram",
          "ram-pool-absent",
        ],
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

  test("observes no running trim when inventory and route agree the pool is absent", async () => {
    const { dependencies } = cluster("ram-pool-absent\n");
    dependencies.readRoute = async () => ({ state: "absent" });
    expect(await observeRamPoolTrim(dependencies)).toMatchObject({
      route: { state: "absent" },
      trim: "idle",
    });
  });

  test("fails if the pool inventory disagrees with an online route", async () => {
    const { dependencies } = cluster("ram-pool-absent\n");
    await expect(observeRamPoolTrim(dependencies)).rejects.toThrow(
      "zfspv-pool-ram was absent with route state ready",
    );
  });

  test("fails on malformed status while the pool remains in inventory", async () => {
    const { dependencies } = cluster("\n");
    await expect(observeRamPoolTrim(dependencies)).rejects.toThrow(
      "did not describe zfspv-pool-ram",
    );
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

async function noWait(): Promise<never> {
  throw new Error("unexpected wait");
}

describe("sampleRamPoolTrim", () => {
  const start = NOW.getTime() / 1000;

  test("waits for idle and skips republished pre-trim bytes", async () => {
    const { dependencies } = cluster(COMPLETED);
    let elapsed = 0;
    const statuses = [RUNNING, COMPLETED, COMPLETED];
    dependencies.execInPod = async (_pod, command) => {
      expect(command).toEqual(["zpool", "status", "-t", "zfspv-pool-ram"]);
      return statuses.shift() ?? "";
    };
    dependencies.now = () => new Date(NOW.getTime() + elapsed);
    dependencies.readRoute = async () => ({
      ...ROUTE,
      publishedAt: String(start + elapsed / 1000),
      statusAt: String(start + (elapsed >= 6000 ? 5 : 2)),
      residentBytes:
        elapsed >= 6000
          ? String(Number(ROUTE.allocBytes) + 123)
          : ROUTE.residentBytes,
    });
    await expect(
      sampleRamPoolTrim(dependencies, ROUTE.poolGuid, async (ms) => {
        elapsed += ms;
      }),
    ).resolves.toEqual({
      finishedAt: new Date(NOW.getTime() + 2000).toISOString(),
      residualDriftBytes: 123,
    });
    expect(elapsed).toBe(6000);
    expect(statuses).toHaveLength(0);
  });

  test.each([RUNNING, COMPLETED])(
    "bounds a stuck trim or stale status (%#)",
    async (trimOutput) => {
      const { dependencies } = cluster(trimOutput);
      dependencies.readRoute = async () => ({
        ...ROUTE,
        statusAt: ROUTE.publishedAt,
      });
      let elapsed = 0;
      await expect(
        sampleRamPoolTrim(dependencies, ROUTE.poolGuid, async (ms) => {
          elapsed += ms;
        }),
      ).resolves.toBeNull();
      expect(elapsed).toBe(40_000);
    },
  );

  test("rejects a suspended trim, older publisher, changed pool, invalid or future sample", async () => {
    const { dependencies } = cluster(SUSPENDED);
    await expect(
      sampleRamPoolTrim(dependencies, ROUTE.poolGuid, noWait),
    ).resolves.toBeNull();
    const fresh = {
      ...ROUTE,
      statusAt: String(start + 1),
      publishedAt: String(start + 1),
    };
    for (const route of [
      ROUTE,
      { ...fresh, poolGuid: "other" },
      { ...fresh, state: "absent" },
      { ...fresh, allocBytes: "?" },
      { ...fresh, statusAt: String(start + 3) },
      { ...fresh, publishedAt: String(start + 10) },
    ]) {
      const { dependencies: sample } = cluster(COMPLETED);
      sample.readRoute = async () => route;
      let reads = 0;
      sample.now = () => new Date(NOW.getTime() + 2000 * reads++);
      await expect(
        sampleRamPoolTrim(sample, ROUTE.poolGuid, noWait),
      ).resolves.toBeNull();
    }
  });
});

describe("requestRamPoolTrim", () => {
  const LISKOV = { node: "liskov", pod: "zfs-zpool-collector-liskov" };

  test("starts a trim without waiting or forcing when none is running", async () => {
    const { dependencies, calls } = cluster(COMPLETED);
    expect(await requestRamPoolTrim(dependencies, ROUTE.poolGuid)).toBe(
      "started",
    );
    expect(calls[0]).toEqual({
      pod: LISKOV,
      command: ["zpool", "status", "-t", "zfspv-pool-ram"],
    });
    expect(calls[1]?.pod).toEqual(LISKOV);
    expect(calls[1]?.command.slice(-3)).toEqual([
      "ci-ram-pool-trim",
      "zfspv-pool-ram",
      ROUTE.poolGuid,
    ]);
    expect(calls[1]?.command[2]).toContain('exec zpool trim "$1"');
  });

  test("the collector refuses to trim a replacement pool with the same name", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "ram-pool-guid-"));
    const logPath = path.join(directory, "calls");
    try {
      await writeFile(
        path.join(directory, "zpool"),
        String.raw`#!/bin/sh
printf '%s\n' "$*" >> "$RAM_POOL_TEST_CALLS"
printf '%s\n' 9876543210987654321
`,
        { mode: 0o755 },
      );
      const { dependencies } = cluster(COMPLETED);
      const execInPod = dependencies.execInPod;
      dependencies.execInPod = async (pod, command) => {
        if (command[0] !== "sh") return await execInPod(pod, command);
        const result = Bun.spawnSync([...command], {
          env: {
            ...Bun.env,
            PATH: `${directory}:${Bun.env["PATH"] ?? ""}`,
            RAM_POOL_TEST_CALLS: logPath,
          },
          windowsHide: true,
        });
        if (result.exitCode !== 0) throw new Error(result.stderr.toString());
        return result.stdout.toString();
      };
      await expect(
        requestRamPoolTrim(dependencies, ROUTE.poolGuid),
      ).rejects.toThrow(
        "RAM pool GUID changed from 1234567890123456789 to 9876543210987654321 before trim",
      );
      expect(await Bun.file(logPath).text()).toBe(
        "get -Hp -o value guid zfspv-pool-ram\n",
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test.each([
    [RUNNING, "running"],
    [SUSPENDED, "suspended"],
  ] as const)(
    "leaves a running or suspended trim alone (%#)",
    async (output, outcome) => {
      const { dependencies, calls } = cluster(output);
      expect(await requestRamPoolTrim(dependencies, ROUTE.poolGuid)).toBe(
        outcome,
      );
      expect(calls.map((call) => call.command)).toEqual([
        ["zpool", "status", "-t", "zfspv-pool-ram"],
      ]);
    },
  );
});
