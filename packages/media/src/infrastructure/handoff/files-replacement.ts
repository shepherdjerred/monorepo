import { z } from "zod";
import type {
  MediaRuntimeState,
  MediaStorageAuthority,
  Prisma,
} from "#generated/prisma/client.ts";
import type { Database } from "#infrastructure/database.ts";
import { FilesRolloutTarget } from "#integrations/legacy-observer/files-rollout.ts";
import type { StorageObserver } from "#integrations/legacy-observer/runtime.ts";
import { LEGACY_OBSERVER_CONFIG } from "#integrations/legacy-observer/config.ts";
import { LegacyObservationError } from "#integrations/legacy-observer/wire.ts";
import { snapshotHash } from "#migration/profile-import.ts";
import {
  CanonicalMountEvidenceSchema,
  ManagedStorageApprovalEnvelopeSchema,
  type CanonicalMountEvidence,
} from "#shared/canonical-storage.ts";
import { ownerHealthKey } from "#shared/notification-authority.ts";
import { managedStorageApproval } from "./managed-storage-approval.ts";
import { readRuntimeProof } from "./runtime-proof.ts";

const kind = "managed_files_replacement_v1";
const resultKind = "managed_files_replacement_result_v1";
const receiptKey = (epoch: number, version: number) =>
  `files-replacement:${String(epoch)}:${String(version)}`;
const interruption = z.enum([
  "canonical_worker_not_unique",
  "canonical_worker_not_running",
  "canonical_worker_not_ready",
  "canonical_worker_old_template",
  "canonical_worker_rollout_incomplete",
]);
const receipt = z.strictObject({
  recoveryEpoch: z.int().nonnegative(),
  runtimeVersion: z.int().positive(),
  approvalId: z.uuid(),
  approvalHash: z.string().regex(/^[a-f0-9]{64}$/u),
  previous: CanonicalMountEvidenceSchema,
  target: FilesRolloutTarget,
  reason: interruption,
});

async function pendingReceipt(db: Database, runtime: MediaRuntimeState) {
  if (runtime.mode !== "observe" || runtime.ownershipConfirmed) return null;
  const key = receiptKey(runtime.recoveryEpoch, runtime.version);
  const event = await db.applicationEvent.findUnique({
    where: { dedupeKey: key },
  });
  if (event?.kind !== kind) return null;
  const plan = receipt.parse(event.payload);
  if (
    plan.recoveryEpoch !== runtime.recoveryEpoch ||
    plan.runtimeVersion !== runtime.version
  )
    return null;
  const result = await db.applicationEvent.findUnique({
    where: { dedupeKey: `${key}:result` },
  });
  return result === null ? plan : null;
}

/** Only a witnessed Recreate interruption may start a plan. Absent Argo proof
 * always leaves the existing storage revocation and owner recovery intact. */
export async function observeReplacement(
  db: Database,
  observer: StorageObserver,
  runtime: MediaRuntimeState,
  input: { proof: CanonicalMountEvidence | null; error: unknown },
) {
  const { proof, error } = input;
  const pending = await pendingReceipt(db, runtime);
  const gap = interruption.safeParse(
    error instanceof LegacyObservationError ? error.code : null,
  );
  const opening =
    gap.success && runtime.mode === "active" && runtime.ownershipConfirmed;
  const observe = observer.observeFilesRollout;
  const rollout =
    observe !== undefined &&
    (opening || (pending !== null && (proof !== null || gap.success)))
      ? await observe(proof).catch(() => null)
      : null;
  return { pending, rollout, reason: gap.data };
}

type Observation = Awaited<ReturnType<typeof observeReplacement>>;

async function originalApproval(
  tx: Prisma.TransactionClient,
  runtime: MediaRuntimeState,
) {
  const { recoveryEpoch: epoch, version } = runtime;
  const direct = await tx.applicationEvent.findUnique({
    where: { dedupeKey: `managed-storage:${String(epoch)}:${String(version)}` },
  });
  if (direct !== null) return direct;
  // Repeated replacements carry the last owner activation forward. They never
  // mint another owner approval or attribute an automatic action to that owner.
  const previous = await tx.applicationEvent.findUnique({
    where: { dedupeKey: `${receiptKey(epoch, version - 1)}:result` },
  });
  if (previous?.kind !== resultKind) return null;
  const result = z
    .object({ resumed: z.literal(true), approvalId: z.uuid() })
    .safeParse(previous.payload);
  return result.success
    ? tx.applicationEvent.findUnique({ where: { id: result.data.approvalId } })
    : null;
}

function sameRoots(
  previous: CanonicalMountEvidence,
  current: CanonicalMountEvidence,
) {
  return previous.mounts.every((mount) =>
    current.mounts.some(
      (item) =>
        item.root === mount.root &&
        item.pvcUid === mount.pvcUid &&
        item.volumeName === mount.volumeName &&
        item.volumePath === mount.volumePath,
    ),
  );
}

function currentTarget(target: z.infer<typeof FilesRolloutTarget>) {
  const now = Date.now();
  return (
    Date.parse(target.startedAt) <= now && Date.parse(target.expiresAt) > now
  );
}

async function approvalCurrent(
  tx: Prisma.TransactionClient,
  source: Parameters<typeof managedStorageApproval>[0],
  epoch: number,
) {
  const approved = ManagedStorageApprovalEnvelopeSchema.parse(
    source.payload,
  ).approval;
  if (
    approved.recoveryEpoch !== epoch ||
    approved.mounts.configurationDigest !== snapshotHash(LEGACY_OBSERVER_CONFIG)
  )
    return null;
  const owner = await tx.mediaUser.findUnique({
    where: { id: approved.actorId },
    select: { role: true, restricted: true },
  });
  return owner?.role === "owner" && !owner.restricted
    ? { ...managedStorageApproval(source), evidence: approved.mounts }
    : null;
}

export async function planReplacement(
  tx: Prisma.TransactionClient,
  runtime: MediaRuntimeState,
  rows: MediaStorageAuthority[],
  observation: Observation,
) {
  const { rollout, reason } = observation;
  if (
    runtime.mode !== "active" ||
    !runtime.ownershipConfirmed ||
    rollout === null ||
    rollout.accepted ||
    reason === undefined ||
    !currentTarget(rollout.target)
  )
    return null;
  const { target } = rollout;
  const source = await originalApproval(tx, runtime);
  if (source === null) return null;
  const prior = CanonicalMountEvidenceSchema.safeParse(rows[0]?.evidence);
  if (!prior.success || rows.length !== 2) return null;
  const previous = prior.data;
  const approval = await approvalCurrent(tx, source, runtime.recoveryEpoch);
  if (
    approval === null ||
    !sameRoots(approval.evidence, previous) ||
    !previous.mounts.every(
      (mount) =>
        mount.deploymentUid === target.deploymentUid &&
        mount.generation + 1 === target.generation &&
        mount.specDigest !== target.specDigest &&
        rows.some(
          (row) =>
            row.rootPath === mount.root &&
            row.workerPodUid === mount.podUid &&
            row.pvcUid === mount.pvcUid &&
            row.volumeName === mount.volumeName &&
            row.volumePath === mount.volumePath &&
            row.recoveryEpoch === runtime.recoveryEpoch &&
            row.revokedAt === null &&
            row.expiresAt.getTime() > Date.parse(target.startedAt) &&
            snapshotHash(z.json().parse(row.evidence)) ===
              snapshotHash(previous),
        ),
    )
  )
    return null;
  const plan = receipt.parse({
    recoveryEpoch: runtime.recoveryEpoch,
    runtimeVersion: runtime.version + 1,
    approvalId: approval.id,
    approvalHash: approval.planHash,
    previous,
    target,
    reason,
  });
  await tx.applicationEvent.create({
    data: {
      kind,
      dedupeKey: receiptKey(plan.recoveryEpoch, plan.runtimeVersion),
      payload: plan,
    },
  });
  return plan;
}

async function canResume(
  tx: Prisma.TransactionClient,
  plan: z.infer<typeof receipt>,
  proof: CanonicalMountEvidence,
) {
  const revoked = {
    schemaVersion: 1 as const,
    reason: "media_storage_authority_revoked" as const,
    recoveryEpoch: plan.recoveryEpoch,
    runtimeVersion: plan.runtimeVersion,
    evidenceDigest: snapshotHash(plan),
  };
  const source = await tx.applicationEvent.findUnique({
    where: { dedupeKey: `${ownerHealthKey(revoked)}:source` },
  });
  const approval = await tx.applicationEvent.findUnique({
    where: { id: plan.approvalId },
  });
  if (approval === null) return false;
  const current = await approvalCurrent(tx, approval, plan.recoveryEpoch);
  if (
    source?.kind !== revoked.reason ||
    snapshotHash(z.json().parse(source.payload)) !== snapshotHash(revoked) ||
    current?.planHash !== plan.approvalHash ||
    !sameRoots(plan.previous, proof) ||
    !proof.mounts.every(
      (mount) =>
        mount.deploymentUid === plan.target.deploymentUid &&
        mount.generation === plan.target.generation &&
        mount.specDigest === plan.target.specDigest &&
        mount.podUid !== plan.previous.mounts[0]?.podUid,
    ) ||
    (await tx.mediaHandoffReceipt.count()) !== 0
  )
    return false;
  const authority = await readRuntimeProof(tx);
  return authority.kind === "canonical_storage" && currentTarget(plan.target);
}

/** Caller holds the runtime UPDATE lock. A failed, expired, drifted or
 * superseded selection consumes the receipt without reactivating anything. */
export async function settleReplacement(
  tx: Prisma.TransactionClient,
  observation: Observation,
  proof: CanonicalMountEvidence | null,
  drifted: boolean,
) {
  const { pending, rollout } = observation;
  if (pending === null) return;
  const current =
    !drifted &&
    rollout !== null &&
    currentTarget(pending.target) &&
    snapshotHash(rollout.target) === snapshotHash(pending.target);
  if (current && !rollout.accepted) return;
  const resumed =
    current && proof !== null && (await canResume(tx, pending, proof));
  if (resumed)
    await tx.mediaRuntimeState.update({
      where: { id: "singleton" },
      data: {
        mode: "active",
        ownershipConfirmed: true,
        version: { increment: 1 },
      },
    });
  await tx.applicationEvent.create({
    data: {
      kind: resultKind,
      dedupeKey: `${receiptKey(pending.recoveryEpoch, pending.runtimeVersion)}:result`,
      payload: {
        resumed,
        approvalId: pending.approvalId,
        receiptHash: snapshotHash(pending),
      },
    },
  });
}
