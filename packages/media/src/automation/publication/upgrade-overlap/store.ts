import { z } from "zod";
import type { Operation, Prisma } from "#generated/prisma/client.ts";
import { identityHash } from "#infrastructure/acquisition-identity/snapshot.ts";
import { canonicalJson } from "#migration/profile-import.ts";
import type { PublicationAuthorityReadBudget } from "#infrastructure/publication-proof/read-budget.ts";
import {
  UpgradeCanonicalProofV1Schema,
  UpgradeExposureV1Schema,
  UpgradeOverlapConsumptionV1Schema,
  UpgradeOverlapProofV1Schema,
  type UpgradeExposureV1,
  type UpgradeCanonicalProofV1,
  type UpgradeOverlapProofV1,
  type UpgradeOverlapScopeV1,
} from "./contract.ts";

const exposureKind = "expose_media_upgrade_files_v1";
const proofKind = "verify_media_upgrade_overlap_v1";
const consumeKind = "consume_media_upgrade_overlap_v1";
const canonicalProofKind = "verify_media_upgrade_canonical_v1";
const canonicalConsumeKind = "consume_media_upgrade_canonical_v1";

const Envelope = z.strictObject({
  value: z.json(),
  raw: z.string().min(1).max(4_194_304),
  hash: z.string().regex(/^[0-9a-f]{64}$/u),
});

function prefix(kind: string, scope: UpgradeOverlapScopeV1) {
  return `${kind}:${scope.attemptId}:${scope.filePlanHash}`;
}

function overlapIdentity({
  operationId,
  attemptId,
  filePlanHash,
  recoveryEpoch,
}: UpgradeOverlapScopeV1): UpgradeOverlapScopeV1 {
  return { operationId, attemptId, filePlanHash, recoveryEpoch };
}

function assertScope(
  actual: UpgradeOverlapScopeV1,
  expected: UpgradeOverlapScopeV1,
) {
  if (!sameUpgradeOverlapScopeV1(actual, expected))
    throw new Error("Upgrade overlap receipt belongs to a different plan");
}

export function sameUpgradeOverlapScopeV1(
  actual: UpgradeOverlapScopeV1,
  expected: UpgradeOverlapScopeV1,
): boolean {
  return (
    actual.operationId === expected.operationId &&
    actual.attemptId === expected.attemptId &&
    actual.filePlanHash === expected.filePlanHash &&
    actual.recoveryEpoch === expected.recoveryEpoch
  );
}

export function readEnvelope(
  row: Operation,
  kind: string,
  key: string,
  scope: UpgradeOverlapScopeV1,
) {
  const envelope = Envelope.parse(row.payload);
  if (
    row.kind !== kind ||
    row.idempotencyKey !== key ||
    row.targetId !== scope.attemptId ||
    row.userId !== null ||
    row.status !== "completed" ||
    row.result !== null ||
    envelope.raw !== canonicalJson(envelope.value) ||
    envelope.hash !== identityHash(envelope.value)
  )
    throw new Error("Upgrade overlap receipt changed");
  return envelope;
}

export async function writeEnvelope(
  tx: Prisma.TransactionClient,
  input: {
    kind: string;
    key: string;
    scope: UpgradeOverlapScopeV1;
    value: z.infer<typeof Envelope>["value"];
  },
) {
  const { kind, key, scope, value } = input;
  const payload = {
    value,
    raw: canonicalJson(value),
    hash: identityHash(value),
  };
  const row = await tx.operation.upsert({
    where: { idempotencyKey: key },
    update: {},
    create: {
      kind,
      idempotencyKey: key,
      targetId: scope.attemptId,
      status: "completed",
      payload,
    },
  });
  const envelope = readEnvelope(row, kind, key, scope);
  if (envelope.hash !== payload.hash)
    throw new Error(
      "Upgrade overlap receipt was already recorded for different inputs",
    );
  return { receiptId: row.id, receiptHash: envelope.hash };
}

/** Files records a completed physical exposure under the canonical plan locks. */
export function recordMediaUpgradeExposureV1(
  tx: Prisma.TransactionClient,
  raw: UpgradeExposureV1,
) {
  const exposure = UpgradeExposureV1Schema.parse(raw);
  return writeEnvelope(tx, {
    kind: exposureKind,
    key: `${prefix(exposureKind, exposure)}:${String(exposure.batchIndex)}`,
    scope: exposure,
    value: exposure,
  });
}

export async function readMediaUpgradeExposureV1(
  tx: Prisma.TransactionClient,
  scope: UpgradeOverlapScopeV1,
  batchIndex: number,
  budget?: PublicationAuthorityReadBudget,
) {
  const key = `${prefix(exposureKind, scope)}:${String(batchIndex)}`;
  const row = await tx.operation.findUnique({ where: { idempotencyKey: key } });
  if (row === null) return null;
  budget?.consume(1);
  const envelope = readEnvelope(row, exposureKind, key, scope);
  const exposure = UpgradeExposureV1Schema.parse(envelope.value);
  assertScope(exposure, scope);
  if (exposure.batchIndex !== batchIndex)
    throw new Error("Upgrade overlap exposure changed its batch");
  return { receiptId: row.id, receiptHash: envelope.hash, exposure };
}

function proofKey(proof: UpgradeOverlapProofV1) {
  return `${prefix(proofKind, proof)}:${String(proof.verifiedAtMs)}`;
}

function readProof(row: Operation, scope: UpgradeOverlapScopeV1) {
  const value = Envelope.parse(row.payload).value;
  const proof = UpgradeOverlapProofV1Schema.parse(value);
  const envelope = readEnvelope(row, proofKind, proofKey(proof), scope);
  assertScope(proof, scope);
  return { receiptId: row.id, receiptHash: envelope.hash, proof };
}

export async function readMediaUpgradeProofV1(
  tx: Prisma.TransactionClient,
  scope: UpgradeOverlapScopeV1,
  budget?: PublicationAuthorityReadBudget,
) {
  const row = await latestProof(tx, scope, proofKind);
  budget?.consume(row === null ? 0 : 1);
  return row === null ? null : readProof(row, scope);
}

function latestProof(
  tx: Prisma.TransactionClient,
  scope: UpgradeOverlapScopeV1,
  kind: string,
) {
  return tx.operation.findFirst({
    where: {
      kind,
      targetId: scope.attemptId,
      idempotencyKey: { startsWith: `${prefix(kind, scope)}:` },
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
}

export function recordMediaUpgradeProofV1(
  tx: Prisma.TransactionClient,
  raw: UpgradeOverlapProofV1,
) {
  const proof = UpgradeOverlapProofV1Schema.parse(raw);
  return writeEnvelope(tx, {
    kind: proofKind,
    key: proofKey(proof),
    scope: proof,
    value: proof,
  });
}

export async function readConsumedMediaUpgradeProofV1(
  tx: Prisma.TransactionClient,
  scope: UpgradeOverlapScopeV1,
  budget?: PublicationAuthorityReadBudget,
) {
  const parent = await readConsumption(tx, consumeKind, scope, budget);
  if (parent === null) return null;
  const receipt = readProof(parent.proofRow, scope);
  assertConsumedProof(parent.consumed, receipt);
  return receipt;
}

async function readConsumption(
  tx: Prisma.TransactionClient,
  kind: string,
  scope: UpgradeOverlapScopeV1,
  budget: PublicationAuthorityReadBudget | undefined,
) {
  const key = prefix(kind, scope);
  const row = await tx.operation.findUnique({ where: { idempotencyKey: key } });
  if (row === null) return null;
  budget?.consume(1);
  const consumed = UpgradeOverlapConsumptionV1Schema.parse(
    readEnvelope(row, kind, key, scope).value,
  );
  assertScope(consumed, scope);
  const proofRow = await tx.operation.findUniqueOrThrow({
    where: { id: consumed.proof.receiptId },
  });
  budget?.consume(1);
  return { consumed, proofRow };
}

type VerificationTime = { verifiedAtMs: number; expiresAtMs: number };
type ProofReceipt<Proof extends VerificationTime> = {
  receiptId: string;
  receiptHash: string;
  proof: Proof;
};

function assertConsumedProof(
  consumed: z.infer<typeof UpgradeOverlapConsumptionV1Schema>,
  receipt: ProofReceipt<VerificationTime>,
) {
  if (
    receipt.receiptHash !== consumed.proof.receiptHash ||
    consumed.consumedAtMs < receipt.proof.verifiedAtMs ||
    consumed.consumedAtMs >= receipt.proof.expiresAtMs
  )
    throw new Error("Consumed upgrade proof differs from verification");
}

/** Caller holds its real Files authority; the first native effect consumes fresh evidence once. */
export async function consumeMediaUpgradeProofV1(
  tx: Prisma.TransactionClient,
  scope: UpgradeOverlapScopeV1,
  confirmCurrent: (proof: UpgradeOverlapProofV1) => Promise<void>,
  budget?: PublicationAuthorityReadBudget,
) {
  const consumed = await readConsumedMediaUpgradeProofV1(tx, scope, budget);
  if (consumed !== null) return consumed;
  const current = await readMediaUpgradeProofV1(tx, scope, budget);
  return consumeFreshProof(tx, {
    kind: consumeKind,
    scope,
    current,
    confirmCurrent,
  });
}

async function consumeFreshProof<Proof extends VerificationTime>(
  tx: Prisma.TransactionClient,
  input: {
    kind: string;
    scope: UpgradeOverlapScopeV1;
    current: ProofReceipt<Proof> | null;
    confirmCurrent: (proof: Proof) => Promise<void>;
  },
) {
  const { kind, scope, current, confirmCurrent } = input;
  if (current === null || Date.now() >= current.proof.expiresAtMs) return null;
  await confirmCurrent(current.proof);
  const consumedAtMs = Date.now();
  if (
    consumedAtMs < current.proof.verifiedAtMs ||
    consumedAtMs >= current.proof.expiresAtMs
  )
    return null;
  await writeEnvelope(tx, {
    kind,
    key: prefix(kind, scope),
    scope,
    value: UpgradeOverlapConsumptionV1Schema.parse({
      ...overlapIdentity(scope),
      schemaVersion: 1,
      proof: { receiptId: current.receiptId, receiptHash: current.receiptHash },
      consumedAtMs,
    }),
  });
  return current;
}

function canonicalProofKey(proof: UpgradeCanonicalProofV1) {
  return `${prefix(canonicalProofKind, proof)}:${String(proof.verifiedAtMs)}`;
}

export async function readMediaUpgradeCanonicalProofV1(
  tx: Prisma.TransactionClient,
  scope: UpgradeOverlapScopeV1,
  budget?: PublicationAuthorityReadBudget,
) {
  const row = await latestProof(tx, scope, canonicalProofKind);
  if (row === null) return null;
  budget?.consume(1);
  return readCanonicalProof(tx, row, scope, budget);
}

async function readCanonicalProof(
  tx: Prisma.TransactionClient,
  row: Operation,
  scope: UpgradeOverlapScopeV1,
  budget: PublicationAuthorityReadBudget | undefined,
) {
  const proof = UpgradeCanonicalProofV1Schema.parse(
    Envelope.parse(row.payload).value,
  );
  const envelope = readEnvelope(
    row,
    canonicalProofKind,
    canonicalProofKey(proof),
    scope,
  );
  assertScope(proof, scope);
  await assertOriginalOverlap(tx, proof, budget);
  return { receiptId: row.id, receiptHash: envelope.hash, proof };
}

export async function readConsumedMediaUpgradeCanonicalProofV1(
  tx: Prisma.TransactionClient,
  scope: UpgradeOverlapScopeV1,
  budget?: PublicationAuthorityReadBudget,
) {
  const parent = await readConsumption(tx, canonicalConsumeKind, scope, budget);
  if (parent === null) return null;
  const receipt = await readCanonicalProof(tx, parent.proofRow, scope, budget);
  assertConsumedProof(parent.consumed, receipt);
  return receipt;
}

/** Revalidate the current imported successor on every batch; consume the timed observation once. */
export async function consumeMediaUpgradeCanonicalProofV1(
  tx: Prisma.TransactionClient,
  scope: UpgradeOverlapScopeV1,
  confirmCurrent: (proof: UpgradeCanonicalProofV1) => Promise<void>,
  budget?: PublicationAuthorityReadBudget,
) {
  const consumed = await readConsumedMediaUpgradeCanonicalProofV1(
    tx,
    scope,
    budget,
  );
  if (consumed !== null) {
    await confirmCurrent(consumed.proof);
    return consumed;
  }
  const current = await readMediaUpgradeCanonicalProofV1(tx, scope, budget);
  return consumeFreshProof(tx, {
    kind: canonicalConsumeKind,
    scope,
    current,
    confirmCurrent,
  });
}

export async function recordMediaUpgradeCanonicalProofV1(
  tx: Prisma.TransactionClient,
  raw: UpgradeCanonicalProofV1,
  budget?: PublicationAuthorityReadBudget,
) {
  const proof = UpgradeCanonicalProofV1Schema.parse(raw);
  await assertOriginalOverlap(tx, proof, budget);
  return writeEnvelope(tx, {
    kind: canonicalProofKind,
    key: canonicalProofKey(proof),
    scope: proof,
    value: proof,
  });
}

async function assertOriginalOverlap(
  tx: Prisma.TransactionClient,
  proof: UpgradeCanonicalProofV1,
  budget?: PublicationAuthorityReadBudget,
) {
  const overlap = await readConsumedMediaUpgradeProofV1(tx, proof, budget);
  if (
    overlap?.receiptId !== proof.overlap.receiptId ||
    overlap.receiptHash !== proof.overlap.receiptHash
  )
    throw new Error("Canonical upgrade proof lost its consumed overlap");
}
