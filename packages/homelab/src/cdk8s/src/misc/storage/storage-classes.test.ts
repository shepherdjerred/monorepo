import { App, Chart } from "cdk8s";
import { parseAllDocuments } from "yaml";
import { describe, expect, test } from "vitest";
import { z } from "zod";
import {
  ZFS_SELINUX_MOUNT_OPTION as BACKFILL_MOUNT_OPTION,
  ZFS_SELINUX_STORAGE_CLASSES,
} from "homelab/scripts/zfs-pv-selinux-mount-options.ts";
import {
  CI_RAM_GOLDEN_STORAGE_CLASS,
  CI_RAM_WORKSPACE_STORAGE_CLASS,
  CI_WORKSPACE_STORAGE_CLASS,
  createStorageClasses,
  MC_CAPTURE_STORAGE_CLASS,
  NVME_STORAGE_CLASS,
  NVME_STORAGE_CLASS_LZ4,
  NVME_STORAGE_CLASS_PG,
  SATA_STORAGE_CLASS,
  ZFS_SELINUX_MOUNT_OPTION,
  ZFS_SELINUX_MOUNT_OPTIONS,
} from "./storage-classes.ts";

const StorageClassSchema = z.object({
  kind: z.literal("StorageClass"),
  metadata: z.object({ name: z.string() }),
  provisioner: z.string(),
  mountOptions: z.array(z.string()).optional(),
  parameters: z.record(z.string(), z.string()).optional(),
});

describe("ZFS StorageClasses", () => {
  test("every ZFS StorageClass sets the Talos SELinux mount context", () => {
    const app = new App();
    createStorageClasses(new Chart(app, "storage-classes-test"));
    const classes = parseAllDocuments(app.synthYaml())
      .map((doc) => doc.toJSON())
      .flatMap((res) => {
        const parsed = StorageClassSchema.safeParse(res);
        return parsed.success ? [parsed.data] : [];
      });

    expect(classes.map((sc) => sc.metadata.name).toSorted()).toEqual(
      [
        CI_RAM_GOLDEN_STORAGE_CLASS,
        CI_RAM_WORKSPACE_STORAGE_CLASS,
        CI_WORKSPACE_STORAGE_CLASS,
        MC_CAPTURE_STORAGE_CLASS,
        NVME_STORAGE_CLASS,
        NVME_STORAGE_CLASS_LZ4,
        NVME_STORAGE_CLASS_PG,
        SATA_STORAGE_CLASS,
      ].toSorted(),
    );

    for (const sc of classes) {
      expect(sc.provisioner).toBe("zfs.csi.openebs.io");
      expect(sc.mountOptions).toEqual(ZFS_SELINUX_MOUNT_OPTIONS);
    }

    // Keep the backfill script's StorageClass set and mount option in lockstep
    // with the rendered ZFS StorageClasses.
    expect([...ZFS_SELINUX_STORAGE_CLASSES].toSorted()).toEqual(
      classes.map((sc) => sc.metadata.name).toSorted(),
    );
    expect(BACKFILL_MOUNT_OPTION).toBe(ZFS_SELINUX_MOUNT_OPTION);

    const pgClass = classes.find(
      (sc) => sc.metadata.name === NVME_STORAGE_CLASS_PG,
    );
    expect(pgClass?.parameters).toMatchObject({
      poolname: "zfspv-pool-nvme",
      compression: "lz4",
      recordsize: "16k",
    });
  });
});
