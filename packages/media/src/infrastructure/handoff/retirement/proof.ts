import { z } from "zod";
import type { Prisma } from "#generated/prisma/client.ts";
import { LEGACY_OBSERVER_CONFIG as config } from "#integrations/legacy-observer/config.ts";
import { ApprovedStorageRootsSchema } from "#shared/canonical-storage.ts";
import {
  coversWriters,
  QuiescenceEvidenceSchema,
  type QuiescenceEvidence,
} from "#shared/legacy-observer.ts";
import { snapshotHash, canonicalJson } from "#migration/profile-import.ts";

export const RETIREMENT_KIND = "legacy_writer_retirement_v1";
export const retirementKey = (epoch: number) =>
  "legacy-writer-retirement:" + String(epoch);
const digest = z.string().regex(/^[0-9a-f]{64}$/u);
export const ApprovalSchema = z.strictObject({
  schemaVersion: z.literal(1),
  recoveryEpoch: z.int().nonnegative(),
  runtimeVersion: z.int().nonnegative(),
  actorId: z.uuid(),
  leaseVersion: z.int().nonnegative(),
  stopped: QuiescenceEvidenceSchema.extend({
    installation: QuiescenceEvidenceSchema.shape.installation.unwrap(),
    retirement: z.never().optional(),
  }),
  roots: ApprovedStorageRootsSchema.refine((roots) =>
    roots.every((root) => root.receipt.kind === "legacy"),
  ),
  priorApprovalId: z.uuid().nullable(),
  recoveryId: z.uuid().nullable(),
  observationHash: digest,
});
const envelope = z.strictObject({
  approval: ApprovalSchema,
  raw: z.string(),
  approvalHash: digest,
});
export type Approval = z.infer<typeof ApprovalSchema>;
export type Retirement = { approval: Approval; id: string; hash: string };

export function exactShutdown(evidence: QuiescenceEvidence) {
  return (
    evidence.retirement === undefined &&
    evidence.installation !== undefined &&
    evidence.installation.claimNames.length > 0 &&
    coversWriters(evidence, config.legacyDeployments) &&
    new Set(evidence.controllers.map((c) => c.uid)).size ===
      config.legacyDeployments.length &&
    evidence.targetsDigest === snapshotHash(config.legacyDeployments) &&
    evidence.configurationDigest === snapshotHash(config)
  );
}

export async function retirementForEpoch(
  tx: Pick<Prisma.TransactionClient, "applicationEvent">,
  epoch: number,
): Promise<Retirement | null> {
  const event = await tx.applicationEvent.findUnique({
    where: { dedupeKey: retirementKey(epoch) },
  });
  if (event === null) return null;
  const { approval, raw, approvalHash } = envelope.parse(event.payload);
  if (
    event.kind !== RETIREMENT_KIND ||
    event.actorId !== approval.actorId ||
    epoch !== approval.recoveryEpoch ||
    raw !== canonicalJson(z.json().parse(approval)) ||
    approvalHash !== snapshotHash(z.json().parse(approval)) ||
    !exactShutdown(approval.stopped)
  )
    throw new Error("Media retirement approval changed");
  return { approval, id: event.id, hash: approvalHash };
}

/** Normalize only target_missing for an approved deployment. A new UID at zero
 * replicas is a new controller, not a continuation of the approved shutdown. */
export function retiredInventory(
  raw: QuiescenceEvidence,
  record: Retirement,
): QuiescenceEvidence {
  const { approval, id, hash } = record;
  const original = approval.stopped;
  const claims = raw.installation?.claimNames;
  if (
    raw.retirement !== undefined ||
    raw.installation?.postgresUid !== original.installation.postgresUid ||
    original.installation.claimNames.some(
      (name) => claims?.includes(name) !== true,
    ) ||
    raw.configurationDigest !== original.configurationDigest ||
    raw.targetsDigest !== original.targetsDigest
  )
    return blockedInventory(raw, "retirement_identity_changed");
  for (const controller of raw.controllers) {
    const stopped = original.controllers.find(
      (c) => c.name === controller.name,
    );
    if (
      stopped?.uid !== controller.uid ||
      stopped.generation !== controller.generation ||
      stopped.specDigest !== controller.specDigest
    )
      return blockedInventory(raw, "retirement_controller_changed");
  }
  const absent = original.controllers
    .map((c) => c.name)
    .filter((name) => !raw.controllers.some((c) => c.name === name));
  const missing = raw.blockers.filter(
    (b) =>
      b.kind === "Deployment" &&
      b.code === "target_missing" &&
      absent.includes(b.name),
  );
  if (
    new Set(missing.map((b) => b.name)).size !== absent.length ||
    raw.quiescent !== (raw.blockers.length === 0)
  )
    return blockedInventory(raw, "retirement_inventory_incomplete");
  const blockers = raw.blockers.filter((b) => !missing.includes(b));
  const result = {
    ...raw,
    blockers,
    quiescent: blockers.length === 0,
    retirement: {
      approvalId: id,
      approvalHash: hash,
      recoveryEpoch: approval.recoveryEpoch,
      absent,
    },
  };
  return coversWriters(result, config.legacyDeployments)
    ? result
    : { ...result, quiescent: false };
}

export function blockedInventory(evidence: QuiescenceEvidence, code: string) {
  return {
    ...evidence,
    quiescent: false,
    blockers: [
      { code, kind: "StatefulSet", name: "media-postgresql" },
      ...evidence.blockers.slice(0, 1999),
    ],
  };
}

/** The lease transaction independently verifies the owner seal. Retired
 * evidence may never travel between epochs or silently become ordinary proof. */
export async function verifyWriterRenewal(
  tx: Prisma.TransactionClient,
  epoch: number,
  evidence: QuiescenceEvidence,
) {
  const record = await retirementForEpoch(tx, epoch);
  const seal = evidence.retirement;
  if (record === null) return { valid: seal === undefined, retired: false };
  if (
    seal === undefined ||
    seal.recoveryEpoch !== epoch ||
    seal.approvalId !== record.id ||
    seal.approvalHash !== record.hash
  )
    return { valid: false, retired: true };
  const raw = {
    ...evidence,
    retirement: undefined,
    quiescent: seal.absent.length === 0,
    blockers: seal.absent.map((name) => ({
      kind: "Deployment",
      code: "target_missing",
      name,
    })),
  };
  const verified = retiredInventory(raw, record);
  return {
    valid:
      verified.quiescent &&
      verified.retirement?.absent.join(",") === seal.absent.join(","),
    retired: true,
  };
}
