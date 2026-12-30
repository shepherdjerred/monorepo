import { describe, expect, test } from "vitest";
import {
  buildNextMountOptions,
  hasSelinuxContextOption,
  parseCliFlags,
  parseSeclabelMountedDatasets,
  planMountOptionBackfill,
  ZFS_SELINUX_MOUNT_OPTION,
  ZFS_SELINUX_STORAGE_CLASSES,
  type PersistentVolumeRecord,
} from "./zfs-pv-selinux-mount-options.ts";

function makePv(
  name: string,
  storageClassName: string | undefined,
  options: {
    mountOptions?: string[];
    deletionTimestamp?: string;
    volumeHandle?: string;
    claimRef?: { namespace: string; name: string };
  } = {},
): PersistentVolumeRecord {
  return {
    metadata: {
      name,
      ...(options.deletionTimestamp === undefined
        ? {}
        : { deletionTimestamp: options.deletionTimestamp }),
    },
    spec: {
      ...(storageClassName === undefined ? {} : { storageClassName }),
      ...(options.mountOptions === undefined
        ? {}
        : { mountOptions: options.mountOptions }),
      ...(options.volumeHandle === undefined
        ? {}
        : { csi: { volumeHandle: options.volumeHandle } }),
      ...(options.claimRef === undefined ? {} : { claimRef: options.claimRef }),
    },
    status: { phase: "Bound" },
  };
}

describe("zfs-pv-selinux-mount-options", () => {
  test("includes all eight OpenEBS ZFS StorageClasses", () => {
    expect([...ZFS_SELINUX_STORAGE_CLASSES].toSorted()).toEqual([
      "ci-golden-ram",
      "ci-workspace",
      "ci-workspace-ram",
      "mc-capture-fixture",
      "zfs-hdd",
      "zfs-ssd",
      "zfs-ssd-lz4",
      "zfs-ssd-pg",
    ]);
  });

  test("selects only non-deleting ZFS PVs across all ZFS classes that lack a SELinux context mountOption", () => {
    const plan = planMountOptionBackfill([
      makePv("pv-zfs-missing", "zfs-ssd", {
        claimRef: { namespace: "media", name: "plex" },
      }),
      makePv("pv-zfs-pg-missing", "zfs-ssd-pg"),
      makePv("pv-ci-ram-missing", "ci-workspace-ram"),
      makePv("pv-ci-golden-ram-missing", "ci-golden-ram"),
      makePv("pv-zfs-existing-other-opt", "zfs-hdd", {
        mountOptions: ["noatime"],
      }),
      makePv("pv-zfs-covered", "zfs-ssd-lz4", {
        mountOptions: [ZFS_SELINUX_MOUNT_OPTION],
      }),
      makePv("pv-zfs-custom-context", "ci-workspace", {
        mountOptions: ["context=system_u:object_r:container_file_t:s0"],
      }),
      makePv("pv-zfs-deleting", "zfs-ssd", {
        deletionTimestamp: "2026-12-17T00:00:00Z",
      }),
      makePv("pv-local-path", "local-path"),
      makePv("pv-no-class", undefined),
    ]);

    expect(
      plan.candidates.map((entry) => ({
        name: entry.pv.metadata.name,
        nextMountOptions: entry.nextMountOptions,
      })),
    ).toEqual([
      {
        name: "pv-zfs-missing",
        nextMountOptions: [ZFS_SELINUX_MOUNT_OPTION],
      },
      {
        name: "pv-zfs-pg-missing",
        nextMountOptions: [ZFS_SELINUX_MOUNT_OPTION],
      },
      {
        name: "pv-ci-ram-missing",
        nextMountOptions: [ZFS_SELINUX_MOUNT_OPTION],
      },
      {
        name: "pv-ci-golden-ram-missing",
        nextMountOptions: [ZFS_SELINUX_MOUNT_OPTION],
      },
      {
        name: "pv-zfs-existing-other-opt",
        nextMountOptions: ["noatime", ZFS_SELINUX_MOUNT_OPTION],
      },
    ]);

    expect(plan.skipped).toEqual([
      {
        name: "pv-zfs-covered",
        reason: "already has SELinux context mountOption",
      },
      {
        name: "pv-zfs-custom-context",
        reason: "already has SELinux context mountOption",
      },
      { name: "pv-zfs-deleting", reason: "being deleted" },
    ]);
  });

  test("parses /proc/mounts and skips ZFS datasets currently mounted without context= unless --include-mounted is set", () => {
    const procMounts = [
      "/dev/nvme0n1p4 /var xfs rw,seclabel,relatime 0 0",
      "zfspv-pool-nvme/pvc-mounted-seclabel /var/lib/kubelet/pods/1/mount zfs rw,seclabel,xattr,noacl 0 0",
      "zfspv-pool-ram/pvc-ram-mounted-seclabel /var/lib/kubelet/pods/2/mount zfs rw,seclabel,xattr,noacl 0 0",
      `zfspv-pool-nvme/pvc-already-context /var/lib/kubelet/pods/3/mount zfs rw,${ZFS_SELINUX_MOUNT_OPTION},xattr,noacl 0 0`,
    ].join("\n");

    const mountedWithoutContext = parseSeclabelMountedDatasets(procMounts);
    expect(mountedWithoutContext.has("pvc-mounted-seclabel")).toBe(true);
    expect(
      mountedWithoutContext.has("zfspv-pool-nvme/pvc-mounted-seclabel"),
    ).toBe(true);
    expect(mountedWithoutContext.has("pvc-ram-mounted-seclabel")).toBe(true);
    expect(mountedWithoutContext.has("pvc-already-context")).toBe(false);

    const volumes = [
      makePv("pvc-mounted-seclabel", "zfs-ssd", {
        volumeHandle: "pvc-mounted-seclabel",
      }),
      makePv("pv-ram-handle", "ci-workspace-ram", {
        volumeHandle: "pvc-ram-mounted-seclabel",
      }),
      makePv("pvc-unmounted", "zfs-ssd-pg", {
        volumeHandle: "pvc-unmounted",
      }),
    ];

    const safePlan = planMountOptionBackfill(volumes, {
      mountedWithoutContextDatasets: mountedWithoutContext,
    });
    expect(safePlan.candidates.map((c) => c.pv.metadata.name)).toEqual([
      "pvc-unmounted",
    ]);
    expect(safePlan.skipped).toEqual([
      {
        name: "pvc-mounted-seclabel",
        reason:
          "dataset is currently mounted without context= (re-run with --include-mounted before a planned reboot or scale-to-0 unmount)",
      },
      {
        name: "pv-ram-handle",
        reason:
          "dataset is currently mounted without context= (re-run with --include-mounted before a planned reboot or scale-to-0 unmount)",
      },
    ]);

    const overridePlan = planMountOptionBackfill(volumes, {
      mountedWithoutContextDatasets: mountedWithoutContext,
      includeMounted: true,
    });
    expect(overridePlan.candidates.map((c) => c.pv.metadata.name)).toEqual([
      "pvc-mounted-seclabel",
      "pv-ram-handle",
      "pvc-unmounted",
    ]);
    expect(overridePlan.skipped).toEqual([]);
  });

  test("preserves existing options and does not duplicate context options", () => {
    expect(hasSelinuxContextOption(undefined)).toBe(false);
    expect(hasSelinuxContextOption(["noatime"])).toBe(false);
    expect(hasSelinuxContextOption([ZFS_SELINUX_MOUNT_OPTION])).toBe(true);
    expect(buildNextMountOptions([ZFS_SELINUX_MOUNT_OPTION])).toEqual([
      ZFS_SELINUX_MOUNT_OPTION,
    ]);
  });

  test("parses --apply and --include-mounted and rejects unknown flags", () => {
    expect(parseCliFlags([])).toEqual({ apply: false, includeMounted: false });
    expect(parseCliFlags(["--apply"])).toEqual({
      apply: true,
      includeMounted: false,
    });
    expect(parseCliFlags(["--apply", "--include-mounted"])).toEqual({
      apply: true,
      includeMounted: true,
    });
    expect(() => parseCliFlags(["--force"])).toThrow("Unsupported flag(s)");
  });
});
