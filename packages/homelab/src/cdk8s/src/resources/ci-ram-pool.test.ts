import { App, Chart } from "cdk8s";
import { chmod, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { CI_ADMISSION_BUDGET } from "@shepherdjerred/homelab/cdk8s/src/misc/woodpecker.ts";
import {
  CI_RAM_POOL,
  CI_RAM_POOL_DIR,
  CI_RAM_POOL_MOUNT,
  CI_RAM_POOL_TMPFS_GIB,
  CI_RAM_POOL_VDEV_GIB,
  ciRamPoolMemoryGib,
  ciRamPoolReconcileScript,
  ciRamPoolScript,
  createCiRamPool,
} from "./ci-ram-pool.ts";

const GIB = 1024 ** 3;

const DaemonSetSchema = z.object({
  kind: z.literal("DaemonSet"),
  metadata: z.object({ name: z.string(), namespace: z.string() }),
  spec: z.object({
    template: z.object({
      spec: z.object({
        priorityClassName: z.string(),
        automountServiceAccountToken: z.boolean(),
        tolerations: z.array(z.object({ key: z.string() }).loose()),
        affinity: z.unknown(),
        containers: z.array(
          z
            .object({
              args: z.array(z.string()),
              resources: z.object({
                requests: z.object({ memory: z.string() }).loose(),
                limits: z.object({ memory: z.string() }).loose(),
              }),
              securityContext: z.object({ privileged: z.boolean() }).loose(),
              volumeMounts: z.array(
                z
                  .object({
                    mountPath: z.string(),
                    name: z.string(),
                    mountPropagation: z.string().optional(),
                    readOnly: z.boolean().optional(),
                  })
                  .loose(),
              ),
            })
            .loose(),
        ),
        volumes: z.array(
          z
            .object({
              name: z.string(),
              hostPath: z
                .object({ path: z.string(), type: z.string().optional() })
                .optional(),
            })
            .loose(),
        ),
      }),
    }),
  }),
});

function synth() {
  const chart = new Chart(new App(), "platform", {
    disableResourceNameHashes: true,
  });
  createCiRamPool(chart);
  return chart.toJson();
}

describe("liskov RAM workspace pool", () => {
  it("runs once on liskov, may preempt only CI step pods, and requests the budget's RAM pool memory", () => {
    const daemonSet = DaemonSetSchema.parse(
      synth().find((item) => item.kind === "DaemonSet"),
    );
    expect(daemonSet.metadata).toEqual({
      name: "ci-ram-pool",
      namespace: "node-tuning",
    });
    const pod = daemonSet.spec.template.spec;
    // It gets its memory after a reboot even when CI pods filled liskov
    // first, by preempting `ci-step` pods only (priority-classes.test.ts).
    expect(pod.priorityClassName).toBe("ci-ram-pool-reclaim");
    expect(pod.automountServiceAccountToken).toBe(false);
    expect(pod.tolerations.map(({ key }) => key)).toContain("ci");
    expect(JSON.stringify(pod.affinity)).toContain('"liskov"');

    const [container] = pod.containers;
    expect(container?.securityContext.privileged).toBe(true);
    expect(CI_ADMISSION_BUDGET.ramPool.memory).toBe("13Gi");
    expect(ciRamPoolMemoryGib()).toBe(13);
    expect(container?.resources.requests.memory).toBe(`${String(13 * 1024)}Mi`);
    // Above the tmpfs, so the pod is never killed for pages it may be charged for.
    expect(container?.resources.limits.memory).toBe(
      `${String((CI_RAM_POOL_TMPFS_GIB + 1) * 1024)}Mi`,
    );
  });

  it("mounts the host root read-only and HostToContainer, and the Talos-made pool directory Bidirectionally outside it", () => {
    const daemonSet = DaemonSetSchema.parse(
      synth().find((item) => item.kind === "DaemonSet"),
    );
    const pod = daemonSet.spec.template.spec;
    const [container] = pod.containers;
    // The tmpfs mounted on the pool directory propagates to the host, where
    // ZFS's kernel threads open the vdev; chroot /host sees it through slave
    // propagation and can write nothing else on the host.
    expect(container?.volumeMounts).toEqual([
      {
        name: "ci-ram-pool-host-root",
        mountPath: "/host",
        mountPropagation: "HostToContainer",
        readOnly: true,
      },
      {
        name: "ci-ram-pool-dir",
        mountPath: "/ci-ram-pool",
        mountPropagation: "Bidirectional",
        readOnly: false,
      },
    ]);
    expect(CI_RAM_POOL_MOUNT).toBe("/ci-ram-pool");
    // Never under /host: that view is read-only and HostToContainer, so a
    // tmpfs mounted there would stay in the pod.
    expect(CI_RAM_POOL_MOUNT.startsWith("/host/")).toBe(false);
    // Talos creates the directory (the ci-ram-pool user volume); kubelet's
    // /var/mnt is read-only, so a missing one must fail, not be created.
    expect(pod.volumes.map(({ hostPath }) => hostPath)).toEqual([
      { path: "/", type: "" },
      { path: CI_RAM_POOL_DIR, type: "Directory" },
    ]);
  });

  it("creates a sparse 24 GiB zstd-1 pool with 4 KiB sectors on a 25 GiB tmpfs that is never imported at boot", () => {
    const script = ciRamPoolScript();
    expect(CI_RAM_POOL).toBe("zfspv-pool-ram");
    expect(CI_RAM_POOL_VDEV_GIB).toBe(24);
    expect(script).toContain(
      `mount -t tmpfs -o "size=${String(25 * GIB)},mode=0700,huge=never" ci-ram-pool "$MOUNT"`,
    );
    expect(script).toContain('MOUNT="/ci-ram-pool"');
    expect(script).toContain('HOST_MOUNTINFO="/host/proc/1/mountinfo"');
    expect(script).toContain(`truncate -s ${String(24 * GIB)} "$MOUNT/vdev"`);
    const create = script
      .slice(script.indexOf("zpool create"))
      .split('"$POOL"')[0]
      ?.replaceAll("\\\n", " ")
      .split(/\s+/u);
    expect(create).toEqual(
      expect.arrayContaining([
        "ashift=12",
        "autotrim=on",
        "cachefile=none",
        "failmode=continue",
        "compression=zstd-1",
        "primarycache=metadata",
        "sync=disabled",
        "atime=off",
        "canmount=off",
        "mountpoint=none",
      ]),
    );
    // The vdev path is the host's, which is where ZFS resolves it.
    expect(script).toContain('"$POOL" "$DIR/vdev"');
    expect(script).toContain('DIR="/var/mnt/ci-ram-pool"');
    expect(script).toContain(
      "chroot /host /usr/local/sbin/zpool create \\\n    -o ashift=12",
    );
  });

  it("never destroys, exports, deletes, makes directories or forces anything", () => {
    const script = ciRamPoolScript();
    for (const forbidden of [
      "zpool destroy",
      "zpool export",
      "zfs destroy",
      "umount",
      "rm -",
      "mkdir",
    ]) {
      expect(script).not.toContain(forbidden);
    }
    const words = script.split(/\s+/u);
    expect(words).not.toContain("-f");
    expect(words).not.toContain("--force");
  });

  it("is a valid POSIX shell script", async () => {
    const child = Bun.spawn(["sh", "-n", "-c", ciRamPoolScript()], {
      stderr: "pipe",
    });
    const [stderr, exitCode] = await Promise.all([
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect(exitCode, stderr).toBe(0);
  });
});

// The reconcile state machine, run against fake zpool, mount and truncate
// commands. `chroot ROOT /usr/local/sbin/zpool ARGS` reaches the fake zpool.
const FAKE_CHROOT = `#!/bin/sh
shift 2
echo "zpool $*" >> "$FAKE/calls.log"
case "$1" in
  list)
    if [ ! -f "$FAKE/pool-state" ]; then
      echo "cannot open 'zfspv-pool-ram': no such pool" >&2
      exit 1
    fi
    case "$*" in
      *health*) cat "$FAKE/pool-state" ;;
      *) echo zfspv-pool-ram ;;
    esac
    ;;
  import)
    if [ "$FAKE_IMPORT_FAILS" = 1 ]; then
      echo "cannot import 'zfspv-pool-ram': no such pool available" >&2
      exit 1
    fi
    echo "\${FAKE_RESULT_STATE:-ONLINE}" > "$FAKE/pool-state"
    ;;
  create) echo "\${FAKE_RESULT_STATE:-ONLINE}" > "$FAKE/pool-state" ;;
  status) echo " state: $(cat "$FAKE/pool-state")" ;;
esac
`;
// A tmpfs mounted on the pod's directory reaches PID 1's mount table only
// when propagation works; FAKE_PROPAGATE=0 keeps it in the pod. Its options
// are listed as the kernel lists them: size in KiB, no huge=never.
const FAKE_MOUNT = `#!/bin/sh
echo "mount $*" >> "$FAKE/calls.log"
for target; do :; done
echo "ci-ram-pool $target tmpfs $POOL_TMPFS_OPTIONS 0 0" >> "$FAKE/mounts"
if [ "$FAKE_PROPAGATE" = 1 ]; then
  echo "$HOST_TMPFS_LINE" >> "$FAKE/host/proc/1/mountinfo"
fi
`;
const FAKE_TRUNCATE = `#!/bin/sh
echo "truncate $*" >> "$FAKE/calls.log"
for target; do :; done
: > "$target"
`;

type Scenario = {
  /** The pool's health when it is imported. */
  imported?: string;
  tmpfs?: boolean;
  vdev?: boolean;
  /** A stray file in the pool's directory. */
  stray?: boolean;
  /** Whether a tmpfs on the pod's directory reaches PID 1's mount table. */
  propagated?: boolean;
  /** A mounted tmpfs's options; this pool's own by default. */
  tmpfsOptions?: string;
  /** A stray file on the tmpfs itself. */
  strayOnTmpfs?: boolean;
  /** Whether `zpool import` fails, as for a destroyed pool's vdev. */
  importFails?: boolean;
  /** The health a create or import leaves the pool in. */
  resultState?: string;
};

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

// PID 1's view: the shared /var, the user volume's directory, and (once it
// propagates) the pool's tmpfs on it.
const HOST_MOUNTINFO = [
  "30 1 259:4 / /var rw,relatime shared:27 - xfs /dev/nvme0n1p4 rw",
  `61 30 259:4 /mnt/ci-ram-pool ${CI_RAM_POOL_DIR} rw,relatime shared:27 - xfs /dev/nvme0n1p4 rw`,
];
const HOST_TMPFS_LINE = `412 61 0:93 / ${CI_RAM_POOL_DIR} rw,relatime shared:301 - tmpfs ci-ram-pool rw,size=26214400k,mode=700`;
/** This pool's tmpfs as the kernel lists it: 25 GiB in KiB. */
const POOL_TMPFS_OPTIONS = "rw,size=26214400k,mode=700";

async function reconcile(scenario: Scenario) {
  const fake = await mkdtemp(path.join(tmpdir(), "ci-ram-pool-"));
  directories.push(fake);
  const hostRoot = path.join(fake, "host");
  const mount = path.join(fake, "ci-ram-pool");
  const bin = path.join(fake, "bin");
  const propagated = scenario.propagated ?? true;
  await mkdir(mount, { recursive: true });
  await mkdir(path.join(hostRoot, "proc", "1"), { recursive: true });
  await mkdir(bin);
  for (const [name, body] of [
    ["chroot", FAKE_CHROOT],
    ["mount", FAKE_MOUNT],
    ["truncate", FAKE_TRUNCATE],
  ] as const) {
    await Bun.write(path.join(bin, name), body);
    await chmod(path.join(bin, name), 0o755);
  }
  // The hostPath bind itself is in the mount table; only a tmpfs on it counts.
  const mounts = [`/dev/nvme0n1p4 ${mount} xfs rw 0 0`];
  const hostMounts = [...HOST_MOUNTINFO];
  if (scenario.tmpfs === true) {
    mounts.push(
      `ci-ram-pool ${mount} tmpfs ${scenario.tmpfsOptions ?? POOL_TMPFS_OPTIONS} 0 0`,
    );
    if (propagated) hostMounts.push(HOST_TMPFS_LINE);
  }
  await Bun.write(path.join(fake, "mounts"), `${mounts.join("\n")}\n`);
  await Bun.write(
    path.join(hostRoot, "proc", "1", "mountinfo"),
    `${hostMounts.join("\n")}\n`,
  );
  await Bun.write(path.join(fake, "calls.log"), "");
  if (scenario.imported !== undefined) {
    await Bun.write(path.join(fake, "pool-state"), `${scenario.imported}\n`);
  }
  if (scenario.vdev === true) await Bun.write(path.join(mount, "vdev"), "");
  if (scenario.stray === true || scenario.strayOnTmpfs === true)
    await Bun.write(path.join(mount, "stray"), "");

  const child = Bun.spawn(
    [
      "sh",
      "-c",
      ciRamPoolReconcileScript({
        hostRoot,
        mounts: path.join(fake, "mounts"),
        mount,
      }),
    ],
    {
      env: {
        ...Bun.env,
        FAKE: fake,
        FAKE_RESULT_STATE: scenario.resultState ?? "ONLINE",
        FAKE_PROPAGATE: propagated ? "1" : "0",
        FAKE_IMPORT_FAILS: scenario.importFails === true ? "1" : "0",
        POOL_TMPFS_OPTIONS,
        HOST_TMPFS_LINE,
        PATH: `${bin}:${Bun.env["PATH"] ?? ""}`,
      },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  const log = await Bun.file(path.join(fake, "calls.log")).text();
  const calls = log.split("\n").filter((line) => line.length > 0);
  return {
    exitCode,
    stdout,
    stderr,
    calls,
    mutations: calls.filter(
      (call) =>
        !call.startsWith("zpool list") && !call.startsWith("zpool status"),
    ),
    mount,
    hostMountinfo: path.join(hostRoot, "proc", "1", "mountinfo"),
  };
}

const IMPORT = `zpool import -d ${CI_RAM_POOL_DIR} -o cachefile=none zfspv-pool-ram`;

describe("RAM pool reconcile", () => {
  it("leaves an ONLINE pool alone", async () => {
    const result = await reconcile({
      imported: "ONLINE",
      tmpfs: true,
      vdev: true,
    });
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout).toContain("already ONLINE");
    expect(result.mutations).toEqual([]);
  });

  it("logs the status of an imported pool in any other state and fails without touching it", async () => {
    const result = await reconcile({
      imported: "DEGRADED",
      tmpfs: true,
      vdev: true,
    });
    expect(result.exitCode).toBe(1);
    expect(result.calls).toContain("zpool status zfspv-pool-ram");
    expect(result.stderr).toContain(" state: DEGRADED");
    expect(result.stderr).toContain("FATAL: zfspv-pool-ram is DEGRADED.");
    expect(result.mutations).toEqual([]);
  });

  it("imports the pool from a tmpfs and vdev that outlived it", async () => {
    const result = await reconcile({ tmpfs: true, vdev: true });
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.mutations).toEqual([IMPORT]);
  });

  it("creates the vdev and pool on a mounted tmpfs that has no vdev", async () => {
    const result = await reconcile({ tmpfs: true });
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.mutations).toEqual([
      `truncate -s ${String(24 * GIB)} ${result.mount}/vdev`,
      expect.stringMatching(
        new RegExp(
          `^zpool create .*-o ashift=12 .* zfspv-pool-ram ${CI_RAM_POOL_DIR}/vdev$`,
          "u",
        ),
      ),
    ]);
  });

  it("mounts the tmpfs, then creates the vdev and pool, in an empty directory", async () => {
    const result = await reconcile({});
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.mutations).toEqual([
      `mount -t tmpfs -o size=${String(25 * GIB)},mode=0700,huge=never ci-ram-pool ${result.mount}`,
      `truncate -s ${String(24 * GIB)} ${result.mount}/vdev`,
      expect.stringMatching(/^zpool create /u),
    ]);
  });

  it("fails before any zpool call when the tmpfs it mounted is missing from PID 1's mount table", async () => {
    const result = await reconcile({ propagated: false });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(
      `FATAL: no tmpfs at ${CI_RAM_POOL_DIR} in ${result.hostMountinfo}`,
    );
    expect(result.stderr).toContain("did not propagate to the host");
    // The tmpfs was mounted in the pod; nothing was written to it or to ZFS.
    expect(result.mutations).toEqual([
      `mount -t tmpfs -o size=${String(25 * GIB)},mode=0700,huge=never ci-ram-pool ${result.mount}`,
    ]);
    expect(result.calls.filter((call) => call.startsWith("zpool "))).toEqual([
      `zpool list -H -o name ${CI_RAM_POOL}`,
    ]);
  });

  it("refuses to import from a tmpfs that the host's mount table does not show", async () => {
    const result = await reconcile({
      tmpfs: true,
      vdev: true,
      propagated: false,
    });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(`FATAL: no tmpfs at ${CI_RAM_POOL_DIR}`);
    expect(result.mutations).toEqual([]);
  });

  it("refuses a directory with no tmpfs that is not empty", async () => {
    const result = await reconcile({ stray: true });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(
      "FATAL: /var/mnt/ci-ram-pool is not empty but has no tmpfs",
    );
    expect(result.mutations).toEqual([]);
  });

  it("refuses a tmpfs that is not this pool's before truncating or importing on it", async () => {
    // A 1 GiB leftover, as the 2026-12-10 feasibility test left behind.
    for (const vdev of [false, true]) {
      const result = await reconcile({
        tmpfs: true,
        vdev,
        tmpfsOptions: "rw,size=1048576k,mode=700",
      });
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain(
        `FATAL: the tmpfs at ${CI_RAM_POOL_DIR} is not this pool's: its options are 'rw,size=1048576k,mode=700', not size=26214400k`,
      );
      expect(result.stderr).toContain("Remove a leftover tmpfs");
      expect(result.mutations).toEqual([]);
    }
  });

  it("refuses a tmpfs with transparent huge pages", async () => {
    const result = await reconcile({
      tmpfs: true,
      tmpfsOptions: "rw,size=26214400k,mode=700,huge=always",
    });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("uses transparent huge pages");
    expect(result.mutations).toEqual([]);
  });

  it("checks the size of the tmpfs it mounted itself", async () => {
    const result = await reconcile({});
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stderr).not.toContain("FATAL");
  });

  it("names the recovery path when the vdev does not import, and removes nothing", async () => {
    const result = await reconcile({
      tmpfs: true,
      vdev: true,
      importFails: true,
    });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(
      `FATAL: the vdev in ${CI_RAM_POOL_DIR} does not import as zfspv-pool-ram`,
    );
    expect(result.stderr).toContain("Remove a leftover tmpfs");
    expect(result.mutations).toEqual([IMPORT]);
  });

  it("refuses a tmpfs that holds other files but no vdev", async () => {
    const result = await reconcile({ tmpfs: true, strayOnTmpfs: true });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("has no vdev but holds other files");
    expect(result.mutations).toEqual([]);
  });

  it("fails when the pool it created or imported is not ONLINE", async () => {
    const result = await reconcile({
      tmpfs: true,
      vdev: true,
      resultState: "FAULTED",
    });
    expect(result.exitCode).toBe(1);
    expect(result.mutations).toEqual([IMPORT]);
    expect(result.stderr).toContain(
      "FATAL: zfspv-pool-ram is FAULTED after reconciling",
    );
  });
});
