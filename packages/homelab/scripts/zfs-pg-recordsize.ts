/**
 * One-shot: lower `recordsize` to `16k` on existing production PostgreSQL
 * datasets on the `torvalds` NVMe pool (`zfspv-pool-nvme`).
 *
 * PostgreSQL performs 8 KiB page writes; ZFS defaults to `128k` recordsize,
 * causing substantial read-modify-write amplification on active WAL and table
 * files. Lowering `recordsize` to `16k` (two Postgres pages, preserving strong
 * LZ4 compression) cuts NVMe write amplification without recreating PVCs.
 *
 * The change goes through each OpenEBS `ZFSVolume` CR, never a bare
 * `zfs set`: the ZFS LocalPV node agent reconciles CR properties on update and
 * restart. `spec.recordsize` is editable after creation and applies to newly
 * created files (including every freshly rotated WAL segment and rewritten
 * relation file); existing files keep their previous block size until
 * rewritten.
 *
 * Dry run by default: prints the plan and validates each patch with a
 * server-side dry run. `--apply` patches, then reads back both the CR field
 * (`16k`) and the live dataset property (`16K` in `zfs get`), exiting non-zero
 * unless every candidate converges.
 *
 *   bun scripts/zfs-pg-recordsize.ts            # plan + server-side dry run
 *   bun scripts/zfs-pg-recordsize.ts --apply    # patch and read back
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
  type VolumeClaim,
  type ZfsVolume,
} from "./zfs-openebs.ts";

export const TARGET_RECORDSIZE = "16k";
const POSTGRES_CLAIM_NAME_PATTERN = /^pgdata-.+-postgresql-\d+$/;
const REHEARSAL_NAMESPACE_PATTERN = /rehearsal|recovery/;

export type RecordsizePlan = {
  candidates: ZfsVolume[];
  skipped: { volume: ZfsVolume; reason: string }[];
};

export function normalizeRecordsize(
  value: string | undefined,
): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim().toLowerCase();
  if (trimmed === "16384") return TARGET_RECORDSIZE;
  return trimmed;
}

export function isProductionPostgresClaim(
  claim: VolumeClaim | undefined,
): { ok: true } | { ok: false; reason: string } {
  if (claim === undefined) return { ok: false, reason: "no bound PVC claim" };
  if (claim.phase !== undefined && claim.phase !== "Bound") {
    return { ok: false, reason: `PV phase ${claim.phase}, not Bound` };
  }
  if (!POSTGRES_CLAIM_NAME_PATTERN.test(claim.name)) {
    return { ok: false, reason: "not a PostgreSQL pgdata claim" };
  }
  if (REHEARSAL_NAMESPACE_PATTERN.test(claim.namespace)) {
    return {
      ok: false,
      reason: `rehearsal/recovery namespace ${claim.namespace}`,
    };
  }
  return { ok: true };
}

/**
 * Selects live production PostgreSQL datasets on `torvalds/zfspv-pool-nvme`
 * whose `recordsize` is not yet `16k`.
 */
export function planPostgresRecordsize(
  volumes: readonly ZfsVolume[],
  claims: ReadonlyMap<string, VolumeClaim>,
  liveRecordsize: ReadonlyMap<string, string>,
): RecordsizePlan {
  const plan: RecordsizePlan = { candidates: [], skipped: [] };
  for (const volume of volumes) {
    if (!inScope(volume)) continue;
    const claimCheck = isProductionPostgresClaim(
      claims.get(volume.metadata.name),
    );
    if (!claimCheck.ok) {
      // Only report PostgreSQL rehearsal/recovery volumes in the skip summary
      // so the output stays focused on database volumes.
      const claim = claims.get(volume.metadata.name);
      if (claim !== undefined && POSTGRES_CLAIM_NAME_PATTERN.test(claim.name)) {
        plan.skipped.push({ volume, reason: claimCheck.reason });
      }
      continue;
    }
    const reason = skipReason(volume, liveRecordsize);
    if (reason === undefined) plan.candidates.push(volume);
    else plan.skipped.push({ volume, reason });
  }
  return plan;
}

function skipReason(
  volume: ZfsVolume,
  liveRecordsize: ReadonlyMap<string, string>,
): string | undefined {
  const baseReason = datasetEligibilitySkipReason(volume);
  if (baseReason !== undefined) return baseReason;
  const declared = normalizeRecordsize(volume.spec.recordsize);
  const live = normalizeRecordsize(liveRecordsize.get(datasetName(volume)));
  if (live === undefined) return "dataset not found on the pool";
  if (declared === TARGET_RECORDSIZE && live === TARGET_RECORDSIZE) {
    return `already ${TARGET_RECORDSIZE} in CR and live dataset`;
  }
  return undefined;
}

async function main(): Promise<void> {
  const { apply } = parseArguments(Bun.argv.slice(2));
  const { volumes, pod, claims } = await loadClusterZfsState();
  const targeted = volumes.filter(
    (volume) =>
      inScope(volume) &&
      isProductionPostgresClaim(claims.get(volume.metadata.name)).ok,
  );
  const live = await readLiveZfsProperty(
    pod,
    "recordsize",
    targeted.map((volume) => datasetName(volume)),
  );
  const plan = planPostgresRecordsize(volumes, claims, live);

  const describe = (volume: ZfsVolume) => {
    const liveVal = live.get(datasetName(volume)) ?? "n/a";
    return `${datasetName(volume)}  ${formatVolumeClaim(claims.get(volume.metadata.name))}  CR=${volume.spec.recordsize ?? "unset"} live=${liveVal}`;
  };
  console.log(
    `${TARGET_NODE}/${TARGET_POOL}: ${String(targeted.length)} production PostgreSQL volumes, ${String(plan.candidates.length)} to set recordsize=${TARGET_RECORDSIZE}, ${String(plan.skipped.length)} skipped`,
  );
  for (const volume of plan.candidates)
    console.log(`  16k   ${describe(volume)}`);
  for (const { volume, reason } of plan.skipped)
    console.log(`  skip  ${describe(volume)}  (${reason})`);

  await applyPropertyPatches({
    pod,
    property: "recordsize",
    targetValue: TARGET_RECORDSIZE,
    label: `recordsize=${TARGET_RECORDSIZE}`,
    candidates: plan.candidates,
    apply,
    matches: (declared, actual) =>
      normalizeRecordsize(declared) === TARGET_RECORDSIZE &&
      normalizeRecordsize(actual) === TARGET_RECORDSIZE,
  });
}

if (import.meta.main) {
  await main();
}
