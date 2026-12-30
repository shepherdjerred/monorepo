/**
 * One-shot backfill: attach the Talos SELinux mount context option
 * (`context=system_u:object_r:ephemeral_t:s0`) to existing OpenEBS ZFS
 * PersistentVolumes provisioned before the StorageClass carried `mountOptions`.
 *
 * `PersistentVolume.spec.mountOptions` is API-mutable even when `Bound`, BUT
 * Linux SELinux rejects mounting the same ZFS dataset superblock twice with
 * different security mount options (`SELinux: mount invalid. Same superblock,
 * different security settings` -> INC-133). Therefore this script inspects
 * `/proc/mounts` on `torvalds` and `liskov` and skips any PV whose ZFS dataset
 * is currently mounted without `context=` unless `--include-mounted` is
 * explicitly passed (for a coordinated scale-to-0 unmount or immediately
 * before a planned Talos reboot).
 *
 *   bun packages/homelab/scripts/zfs-pv-selinux-mount-options.ts                           # plan + server dry-run (skips mounted seclabel datasets)
 *   bun packages/homelab/scripts/zfs-pv-selinux-mount-options.ts --apply                   # patch safe (unmounted) PVs + read back
 *   bun packages/homelab/scripts/zfs-pv-selinux-mount-options.ts --apply --include-mounted # include currently-mounted datasets (reboot/unmount required!)
 */
import { z } from "zod";

export const ZFS_SELINUX_MOUNT_OPTION =
  "context=system_u:object_r:ephemeral_t:s0";

export const ZFS_SELINUX_STORAGE_CLASSES: ReadonlySet<string> = new Set([
  "zfs-ssd",
  "zfs-ssd-lz4",
  "zfs-ssd-pg",
  "zfs-hdd",
  "ci-workspace",
  "ci-workspace-ram",
  "ci-golden-ram",
  "mc-capture-fixture",
]);

const CLUSTER_NODES = [
  "torvalds.tailnet-1a49.ts.net",
  "liskov.tailnet-1a49.ts.net",
] as const;

const PersistentVolumeSchema = z.object({
  metadata: z.object({
    name: z.string().min(1),
    deletionTimestamp: z.string().optional(),
  }),
  spec: z.object({
    storageClassName: z.string().optional(),
    mountOptions: z.array(z.string()).optional(),
    csi: z
      .object({
        volumeHandle: z.string().min(1).optional(),
      })
      .optional(),
    claimRef: z
      .object({
        namespace: z.string(),
        name: z.string(),
      })
      .optional(),
  }),
  status: z.object({ phase: z.string().optional() }).optional(),
});

export type PersistentVolumeRecord = z.infer<typeof PersistentVolumeSchema>;

const PersistentVolumeListSchema = z.object({
  items: z.array(PersistentVolumeSchema),
});

type MountOptionCandidate = {
  pv: PersistentVolumeRecord;
  nextMountOptions: string[];
};

type MountOptionBackfillPlan = {
  candidates: MountOptionCandidate[];
  skipped: { name: string; reason: string }[];
};

type BackfillPlanOptions = {
  /**
   * ZFS dataset handles (e.g. `pvc-...` or `zfspv-pool-nvme/pvc-...`) currently
   * mounted on a node without a `context=` SELinux mount option. Patching them
   * while mounted causes SELinux superblock-mismatch deadlocks (INC-133).
   */
  mountedWithoutContextDatasets?: ReadonlySet<string>;
  /**
   * Explicitly allow patching PVs whose dataset is currently mounted without
   * `context=`. Only safe immediately before a planned node reboot or
   * coordinated scale-to-0 unmount of every consumer pod.
   */
  includeMounted?: boolean;
};

type BackfillCliFlags = {
  apply: boolean;
  includeMounted: boolean;
};

export function hasSelinuxContextOption(
  mountOptions: readonly string[] | undefined,
): boolean {
  return (mountOptions ?? []).some((option) => option.startsWith("context="));
}

export function buildNextMountOptions(
  existing: readonly string[] | undefined,
): string[] {
  const current = existing ?? [];
  return hasSelinuxContextOption(current)
    ? [...current]
    : [...current, ZFS_SELINUX_MOUNT_OPTION];
}

/**
 * Parse `/proc/mounts` text and return the set of ZFS dataset identifiers
 * (both full `pool/dataset` source and leaf dataset name) currently mounted
 * without a `context=` SELinux mount option.
 */
export function parseSeclabelMountedDatasets(
  procMountsContent: string,
): Set<string> {
  const datasets = new Set<string>();
  for (const rawLine of procMountsContent.split("\n")) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    const fields = line.split(/\s+/u);
    const source = fields[0];
    const fsType = fields[2];
    const mountOptionsRaw = fields[3];
    if (
      source === undefined ||
      fsType !== "zfs" ||
      mountOptionsRaw === undefined
    ) {
      continue;
    }
    const options = mountOptionsRaw.split(",");
    if (hasSelinuxContextOption(options)) {
      continue;
    }
    datasets.add(source);
    const leaf = source.split("/").at(-1);
    if (leaf !== undefined && leaf.length > 0) {
      datasets.add(leaf);
    }
  }
  return datasets;
}

function isDatasetMountedWithoutContext(
  pv: PersistentVolumeRecord,
  mountedWithoutContextDatasets: ReadonlySet<string> | undefined,
): boolean {
  if (
    mountedWithoutContextDatasets === undefined ||
    mountedWithoutContextDatasets.size === 0
  ) {
    return false;
  }
  const volumeHandle = pv.spec.csi?.volumeHandle;
  if (
    volumeHandle !== undefined &&
    mountedWithoutContextDatasets.has(volumeHandle)
  ) {
    return true;
  }
  return mountedWithoutContextDatasets.has(pv.metadata.name);
}

export function planMountOptionBackfill(
  volumes: readonly PersistentVolumeRecord[],
  options: BackfillPlanOptions = {},
): MountOptionBackfillPlan {
  const candidates: MountOptionCandidate[] = [];
  const skipped: { name: string; reason: string }[] = [];

  for (const pv of volumes) {
    const storageClass = pv.spec.storageClassName;
    if (
      storageClass === undefined ||
      !ZFS_SELINUX_STORAGE_CLASSES.has(storageClass)
    ) {
      continue;
    }
    if (pv.metadata.deletionTimestamp !== undefined) {
      skipped.push({ name: pv.metadata.name, reason: "being deleted" });
      continue;
    }
    if (hasSelinuxContextOption(pv.spec.mountOptions)) {
      skipped.push({
        name: pv.metadata.name,
        reason: "already has SELinux context mountOption",
      });
      continue;
    }
    if (
      options.includeMounted !== true &&
      isDatasetMountedWithoutContext(pv, options.mountedWithoutContextDatasets)
    ) {
      skipped.push({
        name: pv.metadata.name,
        reason:
          "dataset is currently mounted without context= (re-run with --include-mounted before a planned reboot or scale-to-0 unmount)",
      });
      continue;
    }
    candidates.push({
      pv,
      nextMountOptions: buildNextMountOptions(pv.spec.mountOptions),
    });
  }

  return { candidates, skipped };
}

export function parseCliFlags(args: readonly string[]): BackfillCliFlags {
  const supported = new Set(["--apply", "--include-mounted"]);
  const unexpected = args.filter((arg) => !supported.has(arg));
  if (unexpected.length > 0) {
    throw new Error(
      `Unsupported flag(s): ${unexpected.join(", ")}. Supported flags: --apply, --include-mounted.`,
    );
  }
  return {
    apply: args.includes("--apply"),
    includeMounted: args.includes("--include-mounted"),
  };
}

function runCommand(command: readonly string[]): string {
  const [executable, ...rest] = command;
  if (executable === undefined) {
    throw new Error("Command cannot be empty");
  }
  const proc = Bun.spawnSync([executable, ...rest], {
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const stdout = new TextDecoder().decode(proc.stdout);
  if (proc.exitCode !== 0) {
    const stderr = new TextDecoder().decode(proc.stderr).trim();
    throw new Error(
      `${command.join(" ")} failed (exit ${String(proc.exitCode)}): ${stderr || stdout.trim()}`,
    );
  }
  return stdout;
}

function fetchPersistentVolumes(): PersistentVolumeRecord[] {
  const raw = runCommand(["kubectl", "get", "pv", "-o", "json"]);
  return PersistentVolumeListSchema.parse(JSON.parse(raw)).items;
}

function fetchSeclabelMountedDatasets(): Set<string> {
  const mounted = new Set<string>();
  for (const node of CLUSTER_NODES) {
    const procMounts = runCommand([
      "toolkit",
      "talosctl",
      "--nodes",
      node,
      "--endpoints",
      node,
      "read",
      "/proc/mounts",
    ]);
    for (const dataset of parseSeclabelMountedDatasets(procMounts)) {
      mounted.add(dataset);
    }
  }
  return mounted;
}

function patchPersistentVolume(
  candidate: MountOptionCandidate,
  apply: boolean,
): void {
  const patch = JSON.stringify({
    spec: { mountOptions: candidate.nextMountOptions },
  });
  const args = [
    "kubectl",
    "patch",
    "pv",
    candidate.pv.metadata.name,
    "--type=merge",
    "-p",
    patch,
    ...(apply ? [] : ["--dry-run=server"]),
  ];
  runCommand(args);
}

function formatClaim(pv: PersistentVolumeRecord): string {
  const ref = pv.spec.claimRef;
  return ref === undefined ? "(unbound)" : `${ref.namespace}/${ref.name}`;
}

function main(): void {
  const { apply, includeMounted } = parseCliFlags(process.argv.slice(2));
  // Fail closed when checking live mounts: never patch a seclabel-mounted ZFS
  // dataset silently unless --include-mounted was explicitly requested.
  const mountedWithoutContextDatasets = includeMounted
    ? undefined
    : fetchSeclabelMountedDatasets();
  const planOptions: BackfillPlanOptions = {
    includeMounted,
    ...(mountedWithoutContextDatasets === undefined
      ? {}
      : { mountedWithoutContextDatasets }),
  };
  const initialPlan = planMountOptionBackfill(
    fetchPersistentVolumes(),
    planOptions,
  );

  if (includeMounted) {
    console.warn(
      "WARNING: --include-mounted enabled; patching mounted seclabel ZFS PVs requires a coordinated scale-to-0 unmount or Talos reboot (INC-133).",
    );
  }

  console.log(
    `ZFS SELinux mountOptions backfill (${apply ? "APPLY" : "DRY-RUN"}): ` +
      `${String(initialPlan.candidates.length)} candidate(s), ` +
      `${String(initialPlan.skipped.length)} skipped.`,
  );

  for (const candidate of initialPlan.candidates) {
    patchPersistentVolume(candidate, apply);
    console.log(
      `  ${apply ? "patched" : "validated"} ${candidate.pv.metadata.name} ` +
        `(${candidate.pv.spec.storageClassName ?? "?"}, ${formatClaim(candidate.pv)})`,
    );
  }

  if (!apply) {
    return;
  }

  const remaining = planMountOptionBackfill(
    fetchPersistentVolumes(),
    planOptions,
  );
  if (remaining.candidates.length > 0) {
    throw new Error(
      `Readback failed: ${String(remaining.candidates.length)} eligible ZFS PV(s) still missing ${ZFS_SELINUX_MOUNT_OPTION}`,
    );
  }
  console.log(
    `Readback verified: 0 eligible ZFS PVs missing ${ZFS_SELINUX_MOUNT_OPTION} (${String(remaining.skipped.length)} skipped/covered).`,
  );
}

if (import.meta.main) {
  main();
}
