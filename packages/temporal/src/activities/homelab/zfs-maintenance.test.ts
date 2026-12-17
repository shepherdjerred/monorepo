import { describe, expect, it } from "vitest";
import {
  parseManagedZfsPools,
  runZfsMaintenanceWithDependencies,
  selectZfsCollectorPods,
  type ZfsCollectorPodCandidate,
  type ZfsMaintenanceDependencies,
} from "./zfs-maintenance.ts";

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

function dependenciesFor(
  pods: readonly ZfsCollectorPodCandidate[],
  execute: ZfsMaintenanceDependencies["execInPod"],
  heartbeat: ZfsMaintenanceDependencies["heartbeat"] = (details) => {
    expect(details.phase).toBeDefined();
  },
  nodes: readonly string[] = pods.flatMap((pod) =>
    pod.spec?.nodeName === undefined ? [] : [pod.spec.nodeName],
  ),
): ZfsMaintenanceDependencies {
  return {
    listClusterNodes: async () => nodes,
    listCollectorPods: async () => pods,
    execInPod: execute,
    heartbeat,
  };
}

describe("selectZfsCollectorPods", () => {
  it("returns one Running and Ready collector per node in stable order", () => {
    expect(
      selectZfsCollectorPods([
        readyPod("torvalds", "zfs-torvalds"),
        readyPod("liskov", "zfs-liskov"),
      ]),
    ).toEqual([
      { node: "liskov", pod: "zfs-liskov" },
      { node: "torvalds", pod: "zfs-torvalds" },
    ]);
  });

  it("fails on duplicate Ready collectors for one node", () => {
    expect(() =>
      selectZfsCollectorPods([
        readyPod("torvalds", "zfs-a"),
        readyPod("torvalds", "zfs-b"),
      ]),
    ).toThrow("Multiple Running and Ready");
  });

  it("fails when no collector is Running and Ready", () => {
    expect(() => selectZfsCollectorPods([])).toThrow(
      "No Running and Ready zfs-zpool-collector pods",
    );
  });

  it("fails when a collector node has no Ready pod", () => {
    expect(() =>
      selectZfsCollectorPods([
        readyPod("torvalds", "zfs-torvalds"),
        {
          metadata: { name: "zfs-pending" },
          spec: { nodeName: "liskov" },
          status: {
            phase: "Pending",
            conditions: [{ type: "Ready", status: "False" }],
          },
        },
      ]),
    ).toThrow("exactly one Running and Ready");
  });

  it("fails when a collector pod is absent for a cluster node", async () => {
    const deps = dependenciesFor(
      [readyPod("torvalds", "zfs-torvalds")],
      async () => "",
      undefined,
      ["torvalds", "liskov"],
    );

    await expect(runZfsMaintenanceWithDependencies(deps)).rejects.toThrow(
      "node liskov",
    );
  });

  it("fails when a Ready collector lacks node identity", () => {
    expect(() =>
      selectZfsCollectorPods([
        {
          metadata: { name: "zfs-collector" },
          status: {
            phase: "Running",
            conditions: [{ type: "Ready", status: "True" }],
          },
        },
      ]),
    ).toThrow("missing metadata.name or spec.nodeName");
  });
});

describe("parseManagedZfsPools", () => {
  it("keeps the RAM workspace pool, whose autotrim maintenance still sets", () => {
    expect(
      parseManagedZfsPools("zfspv-pool-ram\nzfspv-pool-nvme\n", {
        node: "liskov",
        pod: "zfs-liskov",
      }),
    ).toEqual(["zfspv-pool-nvme", "zfspv-pool-ram"]);
  });

  it("filters unmanaged pools and sorts managed pools", () => {
    expect(
      parseManagedZfsPools("zfspv-pool-nvme\nrpool\nzfspv-pool-hdd\n", {
        node: "torvalds",
        pod: "zfs-torvalds",
      }),
    ).toEqual(["zfspv-pool-hdd", "zfspv-pool-nvme"]);
  });

  it("fails when a node has no managed pools", () => {
    expect(() =>
      parseManagedZfsPools("rpool\n", { node: "liskov", pod: "zfs-liskov" }),
    ).toThrow("No managed ZFS pools");
  });

  it("rejects pool names that cannot safely be passed to the shell", () => {
    expect(() =>
      parseManagedZfsPools("zfspv-pool-nvme; rm -rf /\n", {
        node: "torvalds",
        pod: "zfs-torvalds",
      }),
    ).toThrow("Invalid ZFS pool name");
  });
});

describe("runZfsMaintenanceWithDependencies", () => {
  it("includes node and pool details in heartbeats and results", async () => {
    const heartbeats: Parameters<ZfsMaintenanceDependencies["heartbeat"]>[0][] =
      [];
    const deps = dependenciesFor(
      [readyPod("liskov", "zfs-liskov")],
      async (_pod, command) => {
        if (command === "zpool list -H -o name") {
          return "zfspv-pool-nvme\n";
        }
        return command.startsWith("zpool status") ? "state: ONLINE\n" : "";
      },
      (details) => {
        heartbeats.push(details);
      },
    );

    const result = await runZfsMaintenanceWithDependencies(deps);

    expect(heartbeats).toContainEqual({
      phase: "autotrim",
      node: "liskov",
      pod: "zfs-liskov",
      pool: "zfspv-pool-nvme",
    });
    expect(result).toContain("liskov/zfspv-pool-nvme");
  });

  it("routes each node's discovered pools to its own collector pod", async () => {
    const calls: { node: string; command: string }[] = [];
    const deps = dependenciesFor(
      [readyPod("torvalds", "zfs-torvalds"), readyPod("liskov", "zfs-liskov")],
      async (pod, command) => {
        calls.push({ node: pod.node, command });
        if (command === "zpool list -H -o name") {
          return pod.node === "liskov"
            ? "zfspv-pool-nvme\n"
            : "zfspv-pool-hdd\nzfspv-pool-nvme\n";
        }
        return command.startsWith("zpool status") ? "state: ONLINE\n" : "";
      },
    );

    const result = await runZfsMaintenanceWithDependencies(deps);

    expect(result).toContain("liskov/zfspv-pool-nvme");
    expect(result).toContain("torvalds/zfspv-pool-hdd");
    expect(result).toContain("torvalds/zfspv-pool-nvme");
    expect(
      calls.filter(
        ({ node, command }) =>
          node === "liskov" && command.includes("zfspv-pool-hdd"),
      ),
    ).toEqual([]);
    expect(
      calls.filter(
        ({ node, command }) =>
          node === "torvalds" && command.includes("zfspv-pool-hdd"),
      ).length,
    ).toBe(3);
  });

  it("keeps autotrim on liskov's RAM workspace pool but never scrubs it", async () => {
    const commands: string[] = [];
    const deps = dependenciesFor(
      [readyPod("liskov", "zfs-liskov")],
      async (_pod, command) => {
        commands.push(command);
        if (command === "zpool list -H -o name") {
          return "zfspv-pool-nvme\nzfspv-pool-ram\n";
        }
        return command.startsWith("zpool status") ? "state: ONLINE\n" : "";
      },
    );

    const result = await runZfsMaintenanceWithDependencies(deps);

    expect(commands).toEqual([
      "zpool list -H -o name",
      "zpool set autotrim=on zfspv-pool-nvme",
      "zpool status zfspv-pool-nvme",
      "zpool scrub zfspv-pool-nvme",
      "zpool set autotrim=on zfspv-pool-ram",
    ]);
    expect(result).toBe(
      [
        "liskov/zfspv-pool-nvme: autotrim ok; scrub initiated (ok)",
        "liskov/zfspv-pool-ram: autotrim ok; scrub not run (disposable RAM pool)",
      ].join("\n"),
    );
  });

  it("does not start a scrub that is already in progress", async () => {
    const commands: string[] = [];
    const deps = dependenciesFor(
      [readyPod("torvalds", "zfs-torvalds")],
      async (_pod, command) => {
        commands.push(command);
        if (command === "zpool list -H -o name") {
          return "zfspv-pool-nvme\n";
        }
        return command.startsWith("zpool status")
          ? "scan: scrub in progress\n"
          : "";
      },
    );

    const result = await runZfsMaintenanceWithDependencies(deps);

    expect(result).toContain("already in progress, skipped");
    expect(commands).not.toContain("zpool scrub zfspv-pool-nvme");
  });

  it("includes node, pool, and command context when a command fails", async () => {
    const deps = dependenciesFor(
      [readyPod("torvalds", "zfs-torvalds")],
      async (_pod, command) => {
        if (command === "zpool list -H -o name") {
          return "zfspv-pool-nvme\n";
        }
        throw new Error("permission denied");
      },
    );

    await expect(runZfsMaintenanceWithDependencies(deps)).rejects.toThrow(
      [
        "ZFS maintenance command failed: node=torvalds, pod=zfs-torvalds, ",
        "pool=zfspv-pool-nvme, command=zpool set autotrim=on zfspv-pool-nvme",
      ].join(""),
    );
  });
});
