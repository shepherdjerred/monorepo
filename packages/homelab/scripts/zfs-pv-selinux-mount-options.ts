/**
 * One-shot backfill: attach the Talos SELinux mount context option
 * (`context=system_u:object_r:ephemeral_t:s0`) to existing OpenEBS ZFS
 * PersistentVolumes provisioned before the StorageClass carried `mountOptions`.
 *
 * `PersistentVolume.spec.mountOptions` is API-mutable even when `Bound` and
 * does not unbind or recreate the claim. Each workload picks up the new mount
 * option the next time its pod restarts and remounts the volume.
 *
 *   bun packages/homelab/scripts/zfs-pv-selinux-mount-options.ts          # plan + server dry-run
 *   bun packages/homelab/scripts/zfs-pv-selinux-mount-options.ts --apply  # patch + read back
 */
import { z } from "zod";

export const ZFS_SELINUX_MOUNT_OPTION =
  "context=system_u:object_r:ephemeral_t:s0";

export const ZFS_SELINUX_STORAGE_CLASSES: ReadonlySet<string> = new Set([
  "zfs-ssd",
  "zfs-ssd-lz4",
  "zfs-hdd",
  "ci-workspace",
  "mc-capture-fixture",
]);

const PersistentVolumeSchema = z.object({
  metadata: z.object({
    name: z.string().min(1),
    deletionTimestamp: z.string().optional(),
  }),
  spec: z.object({
    storageClassName: z.string().optional(),
    mountOptions: z.array(z.string()).optional(),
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

export type MountOptionCandidate = {
  pv: PersistentVolumeRecord;
  nextMountOptions: string[];
};

export type MountOptionBackfillPlan = {
  candidates: MountOptionCandidate[];
  skipped: { name: string; reason: string }[];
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

export function planMountOptionBackfill(
  volumes: readonly PersistentVolumeRecord[],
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
    candidates.push({
      pv,
      nextMountOptions: buildNextMountOptions(pv.spec.mountOptions),
    });
  }

  return { candidates, skipped };
}

export function parseApplyFlag(args: readonly string[]): boolean {
  const unexpected = args.filter((arg) => arg !== "--apply");
  if (unexpected.length > 0) {
    throw new Error(
      `Unsupported flag(s): ${unexpected.join(", ")}. Only --apply is supported.`,
    );
  }
  return args.includes("--apply");
}

function runKubectl(args: readonly string[]): string {
  const proc = Bun.spawnSync(["kubectl", ...args], {
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const stdout = new TextDecoder().decode(proc.stdout);
  if (proc.exitCode !== 0) {
    const stderr = new TextDecoder().decode(proc.stderr).trim();
    throw new Error(
      `kubectl ${args.join(" ")} failed (exit ${String(proc.exitCode)}): ${stderr || stdout.trim()}`,
    );
  }
  return stdout;
}

function fetchPersistentVolumes(): PersistentVolumeRecord[] {
  const raw = runKubectl(["get", "pv", "-o", "json"]);
  return PersistentVolumeListSchema.parse(JSON.parse(raw)).items;
}

function patchPersistentVolume(
  candidate: MountOptionCandidate,
  apply: boolean,
): void {
  const patch = JSON.stringify({
    spec: { mountOptions: candidate.nextMountOptions },
  });
  const args = [
    "patch",
    "pv",
    candidate.pv.metadata.name,
    "--type=merge",
    "-p",
    patch,
    ...(apply ? [] : ["--dry-run=server"]),
  ];
  runKubectl(args);
}

function formatClaim(pv: PersistentVolumeRecord): string {
  const ref = pv.spec.claimRef;
  return ref === undefined ? "(unbound)" : `${ref.namespace}/${ref.name}`;
}

function main(): void {
  const apply = parseApplyFlag(process.argv.slice(2));
  const initialPlan = planMountOptionBackfill(fetchPersistentVolumes());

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

  const remaining = planMountOptionBackfill(fetchPersistentVolumes());
  if (remaining.candidates.length > 0) {
    throw new Error(
      `Readback failed: ${String(remaining.candidates.length)} ZFS PV(s) still missing ${ZFS_SELINUX_MOUNT_OPTION}`,
    );
  }
  console.log(
    `Readback verified: 0 ZFS PVs missing ${ZFS_SELINUX_MOUNT_OPTION} (${String(remaining.skipped.length)} total ZFS PVs covered).`,
  );
}

if (import.meta.main) {
  main();
}
