import { z } from "zod";
import type {
  Prisma,
  LegacyWriterLease,
  MediaStorageAuthority,
} from "#generated/prisma/client.ts";
import { MediaError } from "#application/errors.ts";
import { canonicalJson, snapshotHash } from "#migration/profile-import.ts";
import {
  QuiescenceEvidenceSchema,
  MountEvidenceSchema,
  type QuiescenceEvidence,
} from "#shared/legacy-observer.ts";
import {
  CanonicalMountEvidenceSchema,
  NativeStorageAuthoritySchema,
  type ApprovedStorageRoot,
} from "#shared/canonical-storage.ts";
import {
  assertObservationFresh,
  assertCanonicalIdentity,
} from "#migration/native-network/evidence.ts";
import {
  assertNativeStorageRoots,
  resolveNativeStorageRoots,
} from "#infrastructure/native-recovery/storage-provenance.ts";
import { MAX_STORAGE_AUTHORITY_LIFETIME_MS } from "#integrations/legacy-observer/config.ts";
import { lockUnchangedRuntime } from "#infrastructure/handoff/authority.ts";
import {
  exactShutdown,
  ApprovalSchema,
  retiredInventory,
  retirementForEpoch,
  retirementKey,
  RETIREMENT_KIND,
} from "./proof.ts";

export const RetireWritersSchema = z.strictObject({
  expectedEpoch: z.int().nonnegative(),
  expectedVersion: z.int().nonnegative(),
  recoveryId: z.uuid().optional(),
});
export const RetirementReceiptSchema = z.strictObject({
  approvalId: z.uuid(),
  recoveryEpoch: z.int().nonnegative(),
});
type Request = z.infer<typeof RetireWritersSchema>;
type Tx = Prisma.TransactionClient;

function protectedState(): never {
  throw new MediaError(
    "retirement_unverified",
    "Verify the current stopped writers and both approved library mounts before retirement",
    409,
  );
}
function freshObservation(lease: LegacyWriterLease | null, epoch: number) {
  const proof = QuiescenceEvidenceSchema.safeParse(lease?.observation);
  if (
    lease === null ||
    !proof.success ||
    lease.recoveryEpoch !== epoch ||
    lease.configurationDigest !== proof.data.configurationDigest ||
    lease.targetsDigest !== proof.data.targetsDigest ||
    lease.observedAt.getTime() !== Date.parse(proof.data.capturedAt) ||
    lease.expiresAt.getTime() !== Date.parse(proof.data.expiresAt)
  )
    return protectedState();
  const now = Date.now();
  if (
    lease.observedAt.getTime() > now ||
    lease.expiresAt.getTime() <= now ||
    lease.expiresAt.getTime() - lease.observedAt.getTime() >
      MAX_STORAGE_AUTHORITY_LIFETIME_MS
  )
    return protectedState();
  assertObservationFresh(proof.data);
  return { evidence: proof.data, lease };
}

async function pinCanonicalMounts(
  tx: Tx,
  rows: MediaStorageAuthority[],
  roots: ApprovedStorageRoot[],
  proof: QuiescenceEvidence,
) {
  for (const row of rows) {
    const legacy = MountEvidenceSchema.safeParse(row.evidence);
    const restored = NativeStorageAuthoritySchema.safeParse(row.evidence);
    const canonical = CanonicalMountEvidenceSchema.parse(
      legacy.success
        ? {
            schemaVersion: 1,
            namespace: "media",
            kind: "canonical_storage",
            capturedAt: legacy.data.capturedAt,
            expiresAt: legacy.data.expiresAt,
            configurationDigest: legacy.data.configurationDigest,
            mounts: legacy.data.bindings.map((binding) => binding.canonical),
          }
        : restored.success
          ? restored.data.mounts
          : row.evidence,
    );
    assertCanonicalIdentity(canonical, roots);
    if (
      row.workerPodUid !== canonical.mounts[0]?.podUid ||
      row.observedAt.getTime() !== Date.parse(canonical.capturedAt) ||
      row.expiresAt.getTime() !== Date.parse(canonical.expiresAt) ||
      canonical.mounts.some(
        (mount) =>
          proof.installation?.claimNames.includes(mount.pvcName) !== true,
      )
    )
      protectedState();
    if (!legacy.success) continue;
    if (
      legacy.data.bindings.some(
        ({ source }) =>
          !proof.controllers.some(
            (controller) =>
              controller.name === source.deployment &&
              controller.uid === source.deploymentUid &&
              controller.generation === source.generation &&
              controller.specDigest === source.specDigest,
          ),
      )
    )
      protectedState();
    // Both canonical mounts came from the Network worker. Retain the original
    // owner receipts rather than manufacturing a new generic storage grant.
    const pinned = NativeStorageAuthoritySchema.parse({
      schemaVersion: 1,
      kind: "native_restore",
      approvedRoots: roots,
      mounts: canonical,
    });
    await tx.mediaStorageAuthority.update({
      where: { rootPath: row.rootPath, version: row.version },
      data: { evidence: pinned, version: { increment: 1 } },
    });
  }
}

async function originalApproval(
  tx: Tx,
  input: Request,
  evidence: QuiescenceEvidence,
) {
  if (input.recoveryId === undefined) {
    if (
      !exactShutdown(evidence) ||
      (await tx.mediaHandoffReceipt.count()) === 0
    )
      return protectedState();
    const roots = await resolveNativeStorageRoots(tx);
    // A managed-only activation does not establish adoption. Every root
    // must still resolve through an applied original library handoff.
    if (roots.some((root) => root.receipt.kind !== "legacy"))
      return protectedState();
    const rows = await tx.mediaStorageAuthority.findMany({
      where: { recoveryEpoch: input.expectedEpoch, revokedAt: null },
    });
    if (
      rows.length !== 2 ||
      new Set(rows.map((row) => row.workerPodUid)).size !== 1
    )
      return protectedState();
    await pinCanonicalMounts(tx, rows, roots, evidence);
    return { stopped: evidence, roots, priorApprovalId: null };
  }
  // Restore changes the epoch. Require another explicit owner action and
  // the completed restore receipt, while preserving the stopped identities.
  const previous = input.expectedEpoch - 1;
  const prior = await retirementForEpoch(tx, previous);
  const op = await tx.operation.findUnique({
    where: { idempotencyKey: "restore-observe:" + input.recoveryId },
  });
  const receipt = z.object({
    recoveryId: z.literal(input.recoveryId),
    previousEpoch: z.literal(previous),
    recoveryEpoch: z.literal(input.expectedEpoch),
    mode: z.literal("observe"),
  });
  if (
    prior === null ||
    op?.kind !== "restore_observe" ||
    op.status !== "completed" ||
    !receipt.safeParse(op.result).success ||
    !retiredInventory(evidence, prior).quiescent
  )
    return protectedState();
  const roots = await assertNativeStorageRoots(tx, prior.approval.roots);
  return { roots, stopped: prior.approval.stopped, priorApprovalId: prior.id };
}

/** Caller owns the owner-authenticated idempotent command transaction. */
export async function retireWriters(tx: Tx, actorId: string, input: Request) {
  const epoch = input.expectedEpoch;
  const state = await lockUnchangedRuntime(tx, {
    version: input.expectedVersion,
    recoveryEpoch: epoch,
  });
  const restore = input.recoveryId !== undefined;
  if (
    state === null ||
    (restore
      ? state.mode !== "observe" || state.ownershipConfirmed
      : state.mode !== "active" || !state.ownershipConfirmed) ||
    (await retirementForEpoch(tx, epoch)) !== null
  )
    return protectedState();
  await tx.$queryRaw`SELECT "rootPath" FROM "MediaStorageAuthority" ORDER BY "rootPath" FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "LegacyWriterLease" WHERE id='singleton' FOR SHARE`;
  const { lease, evidence } = freshObservation(
    await tx.legacyWriterLease.findUnique({ where: { id: "singleton" } }),
    epoch,
  );
  if (!restore && lease.revokedAt !== null) return protectedState();
  const saved = await originalApproval(tx, input, evidence);
  assertObservationFresh(evidence);
  const approval = ApprovalSchema.parse({
    ...saved,
    schemaVersion: 1,
    recoveryEpoch: epoch,
    runtimeVersion: state.version,
    actorId,
    leaseVersion: lease.version,
    observationHash: snapshotHash(z.json().parse(evidence)),
    recoveryId: input.recoveryId ?? null,
  });
  const raw = canonicalJson(z.json().parse(approval));
  const event = await tx.applicationEvent.create({
    data: {
      dedupeKey: retirementKey(epoch),
      actorId,
      kind: RETIREMENT_KIND,
      payload: {
        approval,
        raw,
        approvalHash: snapshotHash(z.json().parse(approval)),
      },
    },
  });
  return { approvalId: event.id, recoveryEpoch: epoch };
}
