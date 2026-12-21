import { lockUnchangedRuntime } from "./authority.ts";
import type { Database } from "#infrastructure/database.ts";
import {
  coversWriters,
  QuiescenceEvidenceSchema,
  type QuiescenceEvidence,
} from "#shared/legacy-observer.ts";
import { snapshotHash } from "#migration/profile-import.ts";
import {
  LEGACY_OBSERVER_CONFIG,
  MAX_STORAGE_AUTHORITY_LIFETIME_MS,
} from "#integrations/legacy-observer/config.ts";
import { queueOwnerHealth } from "#infrastructure/notifications/owner-health.ts";
import { isManagedStorage } from "./runtime-proof.ts";
import { verifyWriterRenewal, retirementKey } from "./retirement/proof.ts";
import type { Prisma } from "#generated/prisma/client.ts";

/** Keep handoff revocation current without making unrelated managed work depend on legacy health. */
export async function refreshManagedWriterLease(
  db: Database,
  observe: () => Promise<QuiescenceEvidence>,
  signal?: AbortSignal,
): Promise<void> {
  const before = await db.mediaRuntimeState.findUniqueOrThrow({
    where: { id: "singleton" },
  });
  let evidence: QuiescenceEvidence;
  try {
    evidence = await observe();
  } catch {
    signal?.throwIfAborted();
    const failedAt = new Date();
    await db.$transaction(async (tx) => {
      const runtime = await lockUnchangedRuntime(tx, before);
      if (runtime === null) return;
      const previous = await tx.legacyWriterLease.findUnique({
        where: { id: "singleton" },
      });
      if (previous !== null && previous.observedAt > failedAt) return;
      const data = {
        recoveryEpoch: runtime.recoveryEpoch,
        targetsDigest: snapshotHash(LEGACY_OBSERVER_CONFIG.legacyDeployments),
        configurationDigest: snapshotHash(LEGACY_OBSERVER_CONFIG),
        observation: {
          kind: "legacy_observer_unavailable",
          failedAt: failedAt.toISOString(),
        },
        observedAt: failedAt,
        expiresAt: new Date(
          failedAt.getTime() + LEGACY_OBSERVER_CONFIG.evidenceLifetimeMs,
        ),
        revokedAt: failedAt,
      };
      // This is an explicit failure/revocation record, never stopped-writer evidence.
      await tx.legacyWriterLease.upsert({
        where: { id: "singleton" },
        create: { id: "singleton", ...data },
        update: { ...data, version: { increment: 1 } },
      });
      if (
        runtime.mode === "active" &&
        (await tx.applicationEvent.findUnique({
          where: { dedupeKey: retirementKey(runtime.recoveryEpoch) },
        })) !== null
      )
        await revokeRetiredRuntime(tx, snapshotHash(data.observation));
    });
    return;
  }
  await refreshWriterLease(db, () => Promise.resolve(evidence));
}

/** Only the injected trusted observer produces evidence; no HTTP endpoint accepts it. */
export async function refreshWriterLease(
  db: Database,
  observe: () => Promise<QuiescenceEvidence>,
): Promise<void> {
  const before = await db.mediaRuntimeState.findUniqueOrThrow({
    where: { id: "singleton" },
  });
  const evidence = QuiescenceEvidenceSchema.parse(await observe());
  const observedAt = new Date(evidence.capturedAt);
  const expiresAt = new Date(evidence.expiresAt);
  const timestamp = Date.now();
  if (
    observedAt.getTime() > timestamp ||
    expiresAt.getTime() <= timestamp ||
    expiresAt.getTime() - observedAt.getTime() >
      MAX_STORAGE_AUTHORITY_LIFETIME_MS ||
    evidence.configurationDigest !== snapshotHash(LEGACY_OBSERVER_CONFIG) ||
    evidence.targetsDigest !==
      snapshotHash(LEGACY_OBSERVER_CONFIG.legacyDeployments)
  )
    throw new Error("Legacy writer observation invalid");
  await db.$transaction(async (tx) => {
    const runtime = await lockUnchangedRuntime(tx, before);
    if (runtime === null) return;
    const previous = await tx.legacyWriterLease.findUnique({
      where: { id: "singleton" },
    });
    if (previous !== null && previous.observedAt > observedAt) return;
    const renewal = await verifyWriterRenewal(
      tx,
      runtime.recoveryEpoch,
      evidence,
    );
    const clear =
      renewal.valid &&
      coversWriters(evidence, LEGACY_OBSERVER_CONFIG.legacyDeployments);
    const data = {
      recoveryEpoch: runtime.recoveryEpoch,
      targetsDigest: evidence.targetsDigest,
      configurationDigest: evidence.configurationDigest,
      observation: evidence,
      observedAt,
      expiresAt,
      revokedAt: clear ? null : new Date(),
    };
    await tx.legacyWriterLease.upsert({
      where: { id: "singleton" },
      create: { id: "singleton", ...data },
      update: { ...data, version: { increment: 1 } },
    });
    const storage = await tx.mediaStorageAuthority.findMany({
      where: { rootPath: { in: ["/data/movies", "/data/tv"] } },
    });
    const managed =
      storage.length === 2 &&
      storage.every((row) => isManagedStorage(row.evidence));
    if (!clear && (!managed || renewal.retired) && runtime.mode === "active")
      await revokeRetiredRuntime(tx, evidence.inventoryDigest);
  });
}

async function revokeRetiredRuntime(
  tx: Prisma.TransactionClient,
  evidenceDigest: string,
) {
  const revoked = await tx.mediaRuntimeState.update({
    where: { id: "singleton" },
    data: {
      mode: "observe",
      ownershipConfirmed: false,
      version: { increment: 1 },
    },
  });
  await queueOwnerHealth(tx, {
    schemaVersion: 1,
    reason: "legacy_writer_authority_revoked",
    recoveryEpoch: revoked.recoveryEpoch,
    runtimeVersion: revoked.version,
    evidenceDigest,
  });
}
