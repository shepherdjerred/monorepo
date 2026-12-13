import { snapshotHash } from "#migration/profile-import.ts";
import {
  QuiescenceEvidenceSchema,
  type MountBindingRequest,
} from "#shared/legacy-observer.ts";
import { LEGACY_OBSERVER_CONFIG, legacyObserverConfig } from "./config.ts";
import { kubernetesObserverRequest } from "./client.ts";
import { evaluateInventory } from "./evaluate.ts";
import { readInventory } from "./inventory.ts";
import { LegacyObservationError, type ObserverRequest } from "./wire.ts";
import { observeMounts } from "./mounts.ts";
import { observeCanonicalMounts } from "./canonical-mounts.ts";
import { observeFilesRollout } from "./files-rollout.ts";
import type { CanonicalMountEvidence } from "#shared/canonical-storage.ts";

const signalFor = (signal?: AbortSignal) =>
  AbortSignal.any([
    AbortSignal.timeout(LEGACY_OBSERVER_CONFIG.maxDurationMs),
    ...(signal === undefined ? [] : [signal]),
  ]);
export function legacyObserver(
  request: ObserverRequest,
  now: () => number = Date.now,
) {
  return {
    observeFilesRollout(proof: CanonicalMountEvidence | null) {
      return observeFilesRollout(request, signalFor(), proof);
    },
    observeCanonicalMounts(signal?: AbortSignal) {
      return observeCanonicalMounts({
        request,
        signal: signalFor(signal),
        now,
      });
    },
    async observe(signal?: AbortSignal, retainedClaims?: readonly string[]) {
      const capturedAt = now();
      const bounded = signalFor(signal);
      const resolved = await legacyObserverConfig.get("topology");
      const config = resolved.value;
      const first = evaluateInventory(
        await readInventory(request, bounded),
        retainedClaims,
      );
      const second = evaluateInventory(
        await readInventory(request, bounded),
        retainedClaims,
      );
      if (snapshotHash(first) !== snapshotHash(second))
        throw new LegacyObservationError("inventory_changed");
      return QuiescenceEvidenceSchema.parse({
        ...second,
        schemaVersion: 1,
        namespace: "media",
        capturedAt: new Date(capturedAt).toISOString(),
        expiresAt: new Date(
          capturedAt + config.evidenceLifetimeMs,
        ).toISOString(),
        targetsDigest: snapshotHash(config.legacyDeployments),
        configurationDigest: snapshotHash(config),
      });
    },
    observeMountBindings(
      bindings: MountBindingRequest[],
      signal?: AbortSignal,
    ) {
      return observeMounts({
        request,
        bindings,
        signal: signalFor(signal),
        now,
      });
    },
  };
}

type Observer = ReturnType<typeof legacyObserver>;
export type StorageObserver = Pick<Observer, "observeCanonicalMounts"> &
  Partial<Pick<Observer, "observeFilesRollout">>;

export function createLegacyObserver(
  environment: Record<string, string | undefined>,
): Omit<Observer, "observeFilesRollout"> & StorageObserver {
  return legacyObserver(kubernetesObserverRequest(environment));
}
