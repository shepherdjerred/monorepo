/**
 * One-shot: turn on lz4 for the existing uncompressed datasets on the
 * production NVMe pool (node torvalds, pool zfspv-pool-nvme).
 *
 * The change goes through each OpenEBS `ZFSVolume` CR, never a bare
 * `zfs set`: the ZFS LocalPV node agent re-applies every property in the CR
 * when it restarts, so a dataset set by hand would fall back to the CR's
 * `compression: off`. `spec.compression` is editable after creation; the
 * agent runs `zfs set compression=lz4` on the update. Only data written
 * afterwards is compressed, and PVC manifests do not change.
 *
 * A dataset is a candidate when its live `compression` property is `off` and
 * its CR says `off` or leaves compression unset (older and restored volumes
 * carry no field, yet their datasets were created with a local `off`).
 *
 * Dry run by default: it prints the plan and validates each patch with a
 * server-side dry run. `--apply` patches, then reads back both the CR field
 * and the live dataset property, and exits non-zero unless every candidate
 * reads back lz4.
 *
 *   bun scripts/zfs-nvme-lz4.ts            # plan + server-side dry run
 *   bun scripts/zfs-nvme-lz4.ts --apply    # patch and read back
 *
 * How-to: packages/docs/wiki/src/content/docs/how-to/enable-lz4-on-nvme-volumes.md
 */
import {
  TARGET_NODE,
  TARGET_POOL,
  applyPropertyPatches,
  datasetEligibilitySkipReason,
  datasetName,
  formatVolumeClaim,
  inScope,
  loadClusterZfsState,
  parseArguments,
  readLiveZfsProperty,
  type ZfsVolume,
} from "./zfs-openebs.ts";

export type Plan = {
  candidates: ZfsVolume[];
  skipped: { volume: ZfsVolume; reason: string }[];
};

/**
 * Chooses the torvalds NVMe datasets to move to lz4. `liveCompression` maps a
 * dataset name to its live `zfs get compression` value.
 */
export function planLz4(
  volumes: readonly ZfsVolume[],
  liveCompression: ReadonlyMap<string, string>,
): Plan {
  const plan: Plan = { candidates: [], skipped: [] };
  for (const volume of volumes) {
    if (!inScope(volume)) continue;
    const reason = skipReason(volume, liveCompression);
    if (reason === undefined) plan.candidates.push(volume);
    else plan.skipped.push({ volume, reason });
  }
  return plan;
}

function skipReason(
  volume: ZfsVolume,
  liveCompression: ReadonlyMap<string, string>,
): string | undefined {
  const baseReason = datasetEligibilitySkipReason(volume);
  if (baseReason !== undefined) return baseReason;
  const declared = volume.spec.compression;
  if (declared !== undefined && declared !== "off")
    return `CR already declares compression=${declared}`;
  const live = liveCompression.get(datasetName(volume));
  if (live === undefined) return "dataset not found on the pool";
  return live === "off" ? undefined : `live compression is already ${live}`;
}

async function main(): Promise<void> {
  const { apply } = parseArguments(Bun.argv.slice(2));
  const { volumes, pod, claims } = await loadClusterZfsState();
  const targeted = volumes.filter((volume) => inScope(volume));
  const live = await readLiveZfsProperty(
    pod,
    "compression",
    targeted.map((volume) => datasetName(volume)),
  );
  const plan = planLz4(volumes, live);

  const describe = (volume: ZfsVolume) =>
    `${datasetName(volume)}  ${formatVolumeClaim(claims.get(volume.metadata.name))}  CR=${volume.spec.compression ?? "unset"}`;
  console.log(
    `${TARGET_NODE}/${TARGET_POOL}: ${String(targeted.length)} volumes, ${String(plan.candidates.length)} to move to lz4, ${String(plan.skipped.length)} skipped`,
  );
  for (const volume of plan.candidates)
    console.log(`  lz4   ${describe(volume)}`);
  for (const { volume, reason } of plan.skipped)
    console.log(`  skip  ${describe(volume)}  (${reason})`);

  await applyPropertyPatches({
    pod,
    property: "compression",
    targetValue: "lz4",
    label: "lz4",
    candidates: plan.candidates,
    apply,
    matches: (declared, actual) => declared === "lz4" && actual === "lz4",
  });
}

if (import.meta.main) {
  await main();
}
