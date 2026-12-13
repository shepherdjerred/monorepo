import type { Database } from "#infrastructure/database.ts";
import type { createLegacyObserver } from "#integrations/legacy-observer/runtime.ts";
import { assertNativeStorageRoots } from "#infrastructure/native-recovery/storage-provenance.ts";
import { assertCanonicalIdentity } from "#migration/native-network/evidence.ts";
import { QuiescenceEvidenceSchema } from "#shared/legacy-observer.ts";
import { CanonicalMountEvidenceSchema } from "#shared/canonical-storage.ts";
import {
  retirementForEpoch,
  retiredInventory,
  blockedInventory,
} from "./proof.ts";

type Observer = ReturnType<typeof createLegacyObserver>;

/** Only the Network worker can supply inventory. A prior restore epoch seeds
 * claim detection, but cannot grant authority in the new epoch. */
export function retirementObserver(db: Database, observer: Observer): Observer {
  return {
    ...observer,
    async observe(signal?: AbortSignal) {
      const runtime = await db.mediaRuntimeState.findUniqueOrThrow({
        where: { id: "singleton" },
      });
      const epoch = runtime.recoveryEpoch;
      const current = await retirementForEpoch(db, epoch);
      const record =
        current ?? (epoch > 0 ? await retirementForEpoch(db, epoch - 1) : null);
      if (record === null) return observer.observe(signal);
      const claims = record.approval.stopped.installation.claimNames;
      const raw = QuiescenceEvidenceSchema.parse(
        await observer.observe(signal, claims),
      );
      try {
        const roots = await assertNativeStorageRoots(db, record.approval.roots);
        const mounts = CanonicalMountEvidenceSchema.parse(
          await observer.observeCanonicalMounts(signal),
        );
        assertCanonicalIdentity(mounts, roots);
        if (mounts.mounts.some((mount) => !claims.includes(mount.pvcName)))
          return blockedInventory(raw, "retirement_claim_changed");
      } catch {
        signal?.throwIfAborted();
        return blockedInventory(raw, "retirement_mount_unverified");
      }
      if (current === null)
        return retiredInventory(raw, record).quiescent
          ? raw
          : blockedInventory(raw, "restore_identity_unverified");
      return retiredInventory(raw, current);
    },
  };
}
