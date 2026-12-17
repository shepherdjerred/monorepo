import { describe, expect, test } from "vitest";
import {
  buildNextMountOptions,
  hasSelinuxContextOption,
  parseApplyFlag,
  planMountOptionBackfill,
  ZFS_SELINUX_MOUNT_OPTION,
  type PersistentVolumeRecord,
} from "./zfs-pv-selinux-mount-options.ts";

function makePv(
  name: string,
  storageClassName: string | undefined,
  options: {
    mountOptions?: string[];
    deletionTimestamp?: string;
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
      ...(options.claimRef === undefined ? {} : { claimRef: options.claimRef }),
    },
    status: { phase: "Bound" },
  };
}

describe("zfs-pv-selinux-mount-options", () => {
  test("selects only non-deleting ZFS PVs that lack a SELinux context mountOption", () => {
    const plan = planMountOptionBackfill([
      makePv("pv-zfs-missing", "zfs-ssd", {
        claimRef: { namespace: "media", name: "plex" },
      }),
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

  test("preserves existing options and does not duplicate context options", () => {
    expect(hasSelinuxContextOption(undefined)).toBe(false);
    expect(hasSelinuxContextOption(["noatime"])).toBe(false);
    expect(hasSelinuxContextOption([ZFS_SELINUX_MOUNT_OPTION])).toBe(true);
    expect(buildNextMountOptions([ZFS_SELINUX_MOUNT_OPTION])).toEqual([
      ZFS_SELINUX_MOUNT_OPTION,
    ]);
  });

  test("parses --apply and rejects unknown flags", () => {
    expect(parseApplyFlag([])).toBe(false);
    expect(parseApplyFlag(["--apply"])).toBe(true);
    expect(() => parseApplyFlag(["--force"])).toThrow("Unsupported flag(s)");
  });
});
