import { lockUnchangedRuntime } from "./authority.ts";
import type { Database } from "#infrastructure/database.ts";
import type { StorageObserver } from "#integrations/legacy-observer/runtime.ts";
import { LegacyObservationError } from "#integrations/legacy-observer/wire.ts";
import {
  observeReplacement,
  planReplacement,
  settleReplacement,
} from "./files-replacement.ts";
import { CanonicalMountEvidenceSchema } from "#shared/canonical-storage.ts";
import { refreshNativeStorageAuthorities } from "#infrastructure/native-recovery/storage-refresh.ts";
import {
  LEGACY_OBSERVER_CONFIG,
  MAX_STORAGE_AUTHORITY_LIFETIME_MS,
} from "#integrations/legacy-observer/config.ts";
import { snapshotHash } from "#migration/profile-import.ts";
import { isManagedStorage } from "./runtime-proof.ts";
import { revokeObservedStorage } from "./storage.ts";
import { z } from "zod";

function observationFailure(interruption: unknown, hasProof: boolean) {
  if (interruption instanceof LegacyObservationError) return interruption.code;
  return hasProof ? "storage_identity_changed" : "invalid_or_missing_proof";
}

/** A fresh installation observes its own ready file worker, independently of old apps. */
export async function refreshManagedStorage(
  db: Database,
  observer: StorageObserver,
  signal?: AbortSignal,
): Promise<boolean> {
  const before = await db.mediaRuntimeState.findUniqueOrThrow({
    where: { id: "singleton" },
  });
  const rows = await db.mediaStorageAuthority.findMany({
    where: { rootPath: { in: ["/data/movies", "/data/tv"] } },
    orderBy: { rootPath: "asc" },
  });
  if (
    rows.some(
      (row) =>
        z.object({ kind: z.literal("native_restore") }).safeParse(row.evidence)
          .success,
    )
  ) {
    if (!rows.every((row) => isManagedStorage(row.evidence))) return false;
    await refreshNativeStorageAuthorities({ db, observer, before, rows });
    return true;
  }
  if (rows.length > 0 && !rows.some((row) => isManagedStorage(row.evidence)))
    return false;
  if ((await db.mediaHandoffReceipt.count()) !== 0) return false;
  if (
    rows.length === 0 &&
    (await db.libraryAsset.count({ where: { owned: true } })) !== 0
  )
    return false;
  let proof: ReturnType<typeof CanonicalMountEvidenceSchema.parse> | null =
    null;
  let interruption: unknown;
  try {
    const observed = CanonicalMountEvidenceSchema.parse(
      await observer.observeCanonicalMounts(signal),
    );
    const now = Date.now();
    if (
      Date.parse(observed.capturedAt) <= now &&
      Date.parse(observed.expiresAt) > now &&
      Date.parse(observed.expiresAt) - Date.parse(observed.capturedAt) <=
        MAX_STORAGE_AUTHORITY_LIFETIME_MS &&
      observed.configurationDigest === snapshotHash(LEGACY_OBSERVER_CONFIG)
    )
      proof = observed;
  } catch (error) {
    signal?.throwIfAborted();
    interruption = error;
  }
  const replacement = await observeReplacement(db, observer, before, {
    proof,
    error: interruption,
  });
  await db.$transaction(async (tx) => {
    const runtime = await lockUnchangedRuntime(tx, before);
    if (runtime === null || (await tx.mediaHandoffReceipt.count()) !== 0)
      return;
    const current = await tx.mediaStorageAuthority.findMany({
      where: { rootPath: { in: ["/data/movies", "/data/tv"] } },
    });
    if (
      current.length !== rows.length ||
      current.some(
        (row) =>
          !rows.some(
            (prior) =>
              prior.rootPath === row.rootPath && prior.version === row.version,
          ),
      )
    )
      return;
    if (
      proof === null ||
      current.some((row) => {
        const mount = proof.mounts.find((item) => item.root === row.rootPath);
        return (
          !isManagedStorage(row.evidence) ||
          row.recoveryEpoch !== runtime.recoveryEpoch ||
          mount?.pvcUid !== row.pvcUid ||
          mount.volumeName !== row.volumeName ||
          mount.volumePath !== row.volumePath
        );
      })
    ) {
      if (current.length === 0) return;
      const plan = await planReplacement(tx, runtime, current, replacement);
      if (plan === null && runtime.mode === "active")
        console.warn(
          JSON.stringify({
            level: "warn",
            event: "media.storage.observation_failed",
            runtimeVersion: runtime.version,
            reason: observationFailure(interruption, proof !== null),
          }),
        );
      // Do not trip fail-safe to permanent observe mode on a transient observation
      // failure (e.g., temporal-workers/media-files rollout) while the existing
      // storage lease is still valid and unexpired. Real storage identity changes
      // (proof !== null) or expired leases still revoke immediately.
      const leaseStillValid =
        proof === null &&
        plan === null &&
        current.length === 2 &&
        current.every(
          (row) =>
            isManagedStorage(row.evidence) &&
            row.recoveryEpoch === runtime.recoveryEpoch &&
            row.revokedAt === null &&
            row.expiresAt.getTime() > Date.now(),
        );
      if (leaseStillValid) return;
      await revokeObservedStorage(tx, {
        where: { rootPath: { in: ["/data/movies", "/data/tv"] } },
        revokeRuntime: runtime.mode === "active",
        evidenceDigest: snapshotHash(plan ?? proof),
      });
      await settleReplacement(tx, replacement, null, proof !== null);
      return;
    }
    for (const mount of proof.mounts) {
      // A fresh observation can reattest the same storage after an outage.
      // Reattestation alone cannot restart a paused runtime.
      const data = {
        recoveryEpoch: runtime.recoveryEpoch,
        pvcUid: mount.pvcUid,
        volumeName: mount.volumeName,
        volumePath: mount.volumePath,
        workerPodUid: mount.podUid,
        evidence: proof,
        observedAt: new Date(proof.capturedAt),
        expiresAt: new Date(proof.expiresAt),
        revokedAt: null,
      };
      await tx.mediaStorageAuthority.upsert({
        where: { rootPath: mount.root },
        create: { rootPath: mount.root, ...data },
        update: { ...data, version: { increment: 1 } },
      });
    }
    await settleReplacement(tx, replacement, proof, false);
  });
  return true;
}
