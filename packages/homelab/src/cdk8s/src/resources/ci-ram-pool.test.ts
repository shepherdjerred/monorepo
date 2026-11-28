import { App, Chart } from "cdk8s";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { CI_ADMISSION_BUDGET } from "@shepherdjerred/homelab/cdk8s/src/misc/woodpecker.ts";
import {
  CI_RAM_POOL,
  CI_RAM_POOL_TMPFS_GIB,
  CI_RAM_POOL_VDEV_GIB,
  ciRamPoolMemoryGib,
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
                z.object({ mountPath: z.string(), name: z.string() }).loose(),
              ),
            })
            .loose(),
        ),
        volumes: z.array(
          z
            .object({
              name: z.string(),
              hostPath: z.object({ path: z.string() }).optional(),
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
  it("runs once on liskov at infrastructure priority and requests the budget's RAM pool memory", () => {
    const daemonSet = DaemonSetSchema.parse(
      synth().find((item) => item.kind === "DaemonSet"),
    );
    expect(daemonSet.metadata).toEqual({
      name: "ci-ram-pool",
      namespace: "node-tuning",
    });
    const pod = daemonSet.spec.template.spec;
    expect(pod.priorityClassName).toBe("infrastructure-critical");
    expect(pod.automountServiceAccountToken).toBe(false);
    expect(pod.tolerations.map(({ key }) => key)).toContain("ci");
    expect(JSON.stringify(pod.affinity)).toContain('"liskov"');

    const [container] = pod.containers;
    expect(container?.securityContext.privileged).toBe(true);
    expect(CI_ADMISSION_BUDGET.ramPool.memory).toBe("12Gi");
    expect(ciRamPoolMemoryGib()).toBe(12);
    expect(container?.resources.requests.memory).toBe(`${String(12 * 1024)}Mi`);
    // Above the tmpfs, so the pod is never killed for pages it may be charged for.
    expect(container?.resources.limits.memory).toBe(
      `${String((CI_RAM_POOL_TMPFS_GIB + 1) * 1024)}Mi`,
    );
    expect(container?.volumeMounts).toEqual([
      expect.objectContaining({ mountPath: "/host" }),
    ]);
    expect(pod.volumes.map(({ hostPath }) => hostPath?.path)).toEqual(["/"]);
  });

  it("creates a sparse 24 GiB zstd-1 pool on a 25 GiB tmpfs that is never imported at boot", () => {
    const script = ciRamPoolScript();
    expect(CI_RAM_POOL).toBe("zfspv-pool-ram");
    expect(CI_RAM_POOL_VDEV_GIB).toBe(24);
    expect(script).toContain(
      `mount -t tmpfs -o "size=${String(25 * GIB)},mode=0700,huge=never" ci-ram-pool "/host/var/mnt/ci-ram-pool"`,
    );
    expect(script).toContain(
      `truncate -s ${String(24 * GIB)} "/host/var/mnt/ci-ram-pool/vdev"`,
    );
    const create = script
      .slice(script.indexOf("zpool create"))
      .split('"$POOL"')[0]
      ?.replaceAll("\\\n", " ")
      .split(/\s+/u);
    expect(create).toEqual(
      expect.arrayContaining([
        "ashift=9",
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
    expect(script).toContain(
      "chroot /host /usr/local/sbin/zpool create \\\n    -o ashift=9",
    );
  });

  it("never destroys, exports or re-creates a pool that exists", () => {
    const script = ciRamPoolScript();
    for (const forbidden of [
      "zpool destroy",
      "zpool export",
      "zpool import",
      "zfs destroy",
      "rm -",
    ]) {
      expect(script).not.toContain(forbidden);
    }
    // Only an absent pool is created; ONLINE is left alone; anything else fails loudly.
    expect(script).toMatch(/""\) create_pool ;;/u);
    expect(script).toMatch(/ONLINE\) echo "\$POOL is already ONLINE/u);
    expect(script).toContain("FATAL: $POOL is $state.");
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
