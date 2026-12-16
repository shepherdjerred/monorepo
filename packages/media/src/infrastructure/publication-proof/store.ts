import type { Prisma } from "#generated/prisma/client.ts";
import { z } from "zod";
import {
  PublicationIntentSchema,
  PublicationIntentRefSchema,
  type PublicationIntent,
  type PublicationIntentRef,
} from "#shared/publication-proof/intent.ts";
import {
  PublicationOutcomeSchema,
  type PublicationOutcome,
} from "#shared/publication-proof/outcome.ts";
import { FilePlanEntrySchema } from "#shared/file-plan.ts";
import {
  nativeAttempt,
  nativeJson,
} from "#infrastructure/native-recovery/snapshots.ts";
import { snapshotHash } from "#migration/profile-import.ts";
import { snapshotPublicationAsset } from "./snapshots.ts";
import type { PublicationAuthorityReadBudget } from "./read-budget.ts";
import { assertPublicationSubtitleEvidence } from "./subtitle-evidence.ts";
import {
  readLockedPublicationSnapshot,
  type LockedPublicationSnapshots,
} from "./queried-snapshots.ts";
import { validateSeriesPackPublicationRowV1 } from "#infrastructure/acquisition-identity/series-pack/publication/store.ts";
import type {
  SeriesPackPublicationIntentRefV3,
  SeriesPackPublicationOutcomeV3,
} from "#shared/acquisition/series-pack-publication-v1.ts";

type StoredPublicationRecord =
  | {
      reference: PublicationIntentRef;
      outcome: PublicationOutcome | null;
    }
  | {
      reference: SeriesPackPublicationIntentRefV3;
      outcome: SeriesPackPublicationOutcomeV3 | null;
    };

export function outcomeAssetParticipantWhere(asset: {
  id: string;
  version: number;
}): Prisma.MediaPublicationTransitionWhereInput[] {
  return [
    {
      outcome: {
        path: ["entries"],
        array_contains: [
          { successor: { id: asset.id, version: asset.version } },
        ],
      },
    },
    {
      outcome: {
        path: ["entries"],
        array_contains: [
          { predecessor: { id: asset.id, version: asset.version } },
        ],
      },
    },
  ];
}

export async function persistPublicationTransitionIntent<
  T extends {
    transitionId: string;
    attemptId: string;
    birthEpoch: number;
    filePlanHash: string;
  },
>(tx: Prisma.TransactionClient, intent: T) {
  const intentHash = snapshotHash(nativeJson(intent));
  await tx.mediaPublicationTransition.create({
    data: {
      id: intent.transitionId,
      attemptId: intent.attemptId,
      birthEpoch: intent.birthEpoch,
      filePlanHash: intent.filePlanHash,
      intent: z.record(z.string(), z.json()).parse(intent),
      intentHash,
    },
  });
  return { transitionId: intent.transitionId, intentHash, intent };
}

export async function loadPublicationIntent(
  tx: Prisma.TransactionClient,
  attemptId: string,
  budget?: PublicationAuthorityReadBudget,
): Promise<PublicationIntentRef | null> {
  const record = await loadPublicationIntentRecord(tx, attemptId, budget);
  if (record === null) return null;
  if (record.reference.intent.schemaVersion !== 1)
    throw new Error(
      "Versioned pack publication requires its explicit protocol reader",
    );
  return PublicationIntentRefSchema.parse(record.reference);
}

/** Historical readers retain the literal protocol version; this never authorizes forward effects. */
export async function loadHistoricalPublicationIntent(
  tx: Prisma.TransactionClient,
  attemptId: string,
  budget?: PublicationAuthorityReadBudget,
) {
  const record = await loadPublicationIntentRecord(tx, attemptId, budget);
  return record?.reference ?? null;
}

/** One call-local immutable parent read, including its already raw-hash-validated outcome. */
export async function loadPublicationIntentRecord(
  tx: Prisma.TransactionClient,
  attemptId: string,
  budget?: PublicationAuthorityReadBudget,
): Promise<StoredPublicationRecord | null> {
  const row = await tx.mediaPublicationTransition.findUnique({
    where: { attemptId },
  });
  if (row === null) return null;
  budget?.consume(1);
  if (z.object({ schemaVersion: z.literal(3) }).safeParse(row.intent).success) {
    if (budget === undefined)
      throw new Error(
        "Versioned pack publication requires its caller's provenance allowance",
      );
    const { reference, outcome } = await validateSeriesPackPublicationRowV1(
      tx,
      row,
      budget,
    );
    return { reference, outcome };
  }
  const { reference, outcome } = await validatePublicationIntentRow(
    tx,
    row,
    budget,
  );
  return { reference, outcome };
}

type TransitionRow = Prisma.MediaPublicationTransitionGetPayload<
  Record<string, never>
>;

/** Actual queried immutable parent and locked attempt, local to one transaction. */
export type QueriedPublicationParent = Awaited<
  ReturnType<typeof loadPublicationIntentFromQueriedTransition>
>;

export async function loadPublicationIntentFromQueriedTransition(
  tx: Prisma.TransactionClient,
  input: {
    transaction: Prisma.TransactionClient;
    transition: TransitionRow;
    budget: PublicationAuthorityReadBudget;
  },
) {
  if (input.transaction !== tx)
    throw new Error("Publication parent belongs to another transaction");
  const record = z
    .object({ schemaVersion: z.literal(3) })
    .safeParse(input.transition.intent).success
    ? await validateSeriesPackPublicationRowV1(
        tx,
        input.transition,
        input.budget,
      )
    : await validatePublicationIntentRow(tx, input.transition, input.budget);
  return {
    ...record,
    transaction: tx,
    budget: input.budget,
    transition: input.transition,
    rawHash: snapshotHash(
      nativeJson({ transition: input.transition, ...record }),
    ),
  };
}

export function assertQueriedPublicationParent(
  tx: Prisma.TransactionClient,
  parent: QueriedPublicationParent,
  budget: PublicationAuthorityReadBudget,
) {
  if (
    parent.transaction !== tx ||
    parent.budget !== budget ||
    parent.rawHash !==
      snapshotHash(
        nativeJson({
          transition: parent.transition,
          reference: parent.reference,
          outcome: parent.outcome,
          attempt: parent.attempt,
        }),
      )
  )
    throw new Error(
      "Publication parent changed or belongs to another transaction/budget",
    );
}

async function validatePublicationIntentRow(
  tx: Prisma.TransactionClient,
  row: TransitionRow,
  budget?: PublicationAuthorityReadBudget,
) {
  if (
    snapshotHash(nativeJson(row.intent)) !== row.intentHash ||
    (row.outcome !== null &&
      snapshotHash(nativeJson(row.outcome)) !== row.outcomeHash)
  )
    throw new Error("Publication stored raw JSON hash changed");
  const intent = PublicationIntentSchema.parse(row.intent);
  for (const entry of intent.entries) assertPublicationSubtitleEvidence(entry);
  const attempt = await tx.acquisitionAttempt.findUniqueOrThrow({
    where: { id: row.attemptId },
  });
  budget?.consume(1);
  if (
    snapshotHash(nativeJson(attempt.filePlan)) !== row.filePlanHash ||
    attempt.recoveryEpoch !== row.birthEpoch ||
    attempt.operationId !== intent.operationId ||
    attempt.edition !== "default"
  )
    throw new Error(
      "Publication original raw FilePlan or birth authority changed",
    );
  if (
    row.id !== intent.transitionId ||
    row.attemptId !== intent.attemptId ||
    row.birthEpoch !== intent.birthEpoch ||
    row.filePlanHash !== intent.filePlanHash ||
    row.intentHash !== snapshotHash(nativeJson(intent))
  )
    throw new Error("Publication intent row binding changed");
  const outcome = assertStoredOutcome(row);
  const reference = PublicationIntentRefSchema.parse({
    transitionId: row.id,
    intentHash: row.intentHash,
    intent,
  });
  return { reference, outcome, attempt };
}

/** Caller holds the complete acquisition locks and actual path proofs before this separate commit. */
export async function createPublicationIntent(
  tx: Prisma.TransactionClient,
  input: PublicationIntent,
  budget?: PublicationAuthorityReadBudget,
  snapshots?: LockedPublicationSnapshots,
): Promise<PublicationIntentRef> {
  const intent = PublicationIntentSchema.parse(input);
  for (const entry of intent.entries) assertPublicationSubtitleEvidence(entry);
  const previous = await loadPublicationIntent(tx, intent.attemptId, budget);
  if (previous !== null) {
    if (previous.intentHash !== snapshotHash(nativeJson(intent)))
      throw new Error("Publication intent cannot be replaced");
    return previous;
  }
  const attempt = await tx.acquisitionAttempt.findUniqueOrThrow({
    where: { id: intent.attemptId },
  });
  if (
    attempt.state === "imported" ||
    attempt.state === "completed" ||
    attempt.edition !== "default" ||
    attempt.operationId !== intent.operationId ||
    attempt.recoveryEpoch !== intent.birthEpoch ||
    snapshotHash(nativeJson(attempt.filePlan)) !== intent.filePlanHash ||
    snapshotHash(nativeAttempt(attempt)) !== intent.attemptSnapshotHash ||
    snapshotHash([...attempt.mediaIds].sort()) !==
      snapshotHash([...intent.mediaIds].sort())
  )
    throw new Error(
      "Publication intent does not match the uncommitted attempt",
    );
  const plan = z
    .array(FilePlanEntrySchema)
    .min(1)
    .max(100)
    .parse(attempt.filePlan);
  if (plan.length !== intent.entries.length)
    throw new Error("Publication intent omitted plan entries");
  for (const item of intent.entries)
    await assertEntry(tx, item, plan, { budget, snapshots });
  return persistPublicationTransitionIntent(tx, intent);
}

/** Actual physical result and DB publication are committed by the same caller transaction. */
export async function commitPublicationOutcome(
  tx: Prisma.TransactionClient,
  input: { intent: PublicationIntentRef; outcome: PublicationOutcome },
  budget?: PublicationAuthorityReadBudget,
  snapshots?: LockedPublicationSnapshots,
): Promise<void> {
  await tx.$queryRaw`SELECT id FROM "MediaPublicationTransition" WHERE id=${input.intent.transitionId} FOR UPDATE`;
  const stored = await loadPublicationIntent(
    tx,
    input.intent.intent.attemptId,
    budget,
  );
  if (
    stored === null ||
    snapshotHash(nativeJson(stored)) !== snapshotHash(nativeJson(input.intent))
  )
    throw new Error("Publication outcome intent changed");
  const outcome = PublicationOutcomeSchema.parse(input.outcome);
  if (
    outcome.transitionId !== stored.transitionId ||
    outcome.intentHash !== stored.intentHash ||
    outcome.filePlanHash !== stored.intent.filePlanHash ||
    outcome.birthEpoch !== stored.intent.birthEpoch ||
    outcome.entries.length !== stored.intent.entries.length ||
    new Set(outcome.entries.map((row) => row.entryOperationId)).size !==
      outcome.entries.length
  )
    throw new Error(
      "Publication outcome omitted or changed whole-plan authority",
    );
  const row = await tx.mediaPublicationTransition.findUniqueOrThrow({
    where: { id: stored.transitionId },
  });
  const hash = snapshotHash(nativeJson(outcome));
  if (row.outcome !== null) {
    if (row.outcomeHash !== hash)
      throw new Error("Publication outcome is immutable");
    return;
  }
  await assertOutcomeEntries(tx, stored, outcome, { budget, snapshots });
  if (outcome.effects.some((effect, index) => effect.ordinal !== index))
    throw new Error("Publication outcome effect prefix is not contiguous");
  await tx.mediaPublicationTransition.update({
    where: { id: row.id },
    data: {
      outcome: z.record(z.string(), z.json()).parse(outcome),
      outcomeHash: hash,
    },
  });
}

function assertStoredOutcome(
  row: Prisma.MediaPublicationTransitionGetPayload<Record<string, never>>,
) {
  if ((row.outcome === null) !== (row.outcomeHash === null))
    throw new Error("Publication outcome hash pair changed");
  if (row.outcome !== null) {
    const outcome = PublicationOutcomeSchema.parse(row.outcome);
    if (
      snapshotHash(nativeJson(outcome)) !== row.outcomeHash ||
      outcome.transitionId !== row.id ||
      outcome.intentHash !== row.intentHash ||
      outcome.filePlanHash !== row.filePlanHash ||
      outcome.birthEpoch !== row.birthEpoch
    )
      throw new Error("Publication outcome parent changed");
    return outcome;
  }
  return null;
}

async function assertEntry(
  tx: Prisma.TransactionClient,
  item: PublicationIntent["entries"][number],
  plan: z.infer<typeof FilePlanEntrySchema>[],
  reads: {
    budget: PublicationAuthorityReadBudget | undefined;
    snapshots: LockedPublicationSnapshots | undefined;
  },
) {
  const { budget, snapshots } = reads;
  const entry = plan.find((row) => row.operationId === item.entry.operationId);
  if (
    entry === undefined ||
    snapshotHash(nativeJson(entry)) !== item.entryHash ||
    snapshotHash(nativeJson(item.entry)) !== item.entryHash
  )
    throw new Error("Publication entry does not match original plan");
  if (entry.previousAssetId === null) {
    if (item.predecessor !== null || item.originalGrant !== null)
      throw new Error("Initial publication has no predecessor grant");
  } else if (
    item.predecessor?.id !== entry.previousAssetId ||
    item.predecessor.version !== entry.previousVersion ||
    item.predecessor.checksum !== entry.previousChecksum ||
    snapshotHash(
      nativeJson(
        await readSnapshot(tx, entry.previousAssetId, budget, snapshots),
      ),
    ) !== snapshotHash(nativeJson(item.predecessor))
  ) {
    throw new Error("Publication predecessor snapshot changed");
  }
  if (await tx.libraryAsset.count({ where: { id: entry.assetId } }))
    throw new Error("Publication successor already exists without this intent");
  if (
    item.participants.some(
      (participant) =>
        participant.libraryKind !== entry.libraryKind ||
        ![entry.assetId, entry.previousAssetId].includes(participant.assetId),
    )
  )
    throw new Error("Publication participant is outside its exact entry");
}

async function assertOutcomeEntries(
  tx: Prisma.TransactionClient,
  stored: PublicationIntentRef,
  outcome: PublicationOutcome,
  reads: {
    budget: PublicationAuthorityReadBudget | undefined;
    snapshots: LockedPublicationSnapshots | undefined;
  },
) {
  const { budget, snapshots } = reads;
  for (const result of outcome.entries) {
    const item = stored.intent.entries.find(
      (entry) => entry.entry.operationId === result.entryOperationId,
    );
    if (item === undefined)
      throw new Error("Publication outcome entry is unknown");
    for (const asset of [result.predecessor, result.successor]) {
      if (
        asset !== null &&
        snapshotHash(
          nativeJson(await readSnapshot(tx, asset.id, budget, snapshots)),
        ) !== snapshotHash(nativeJson(asset))
      )
        throw new Error(
          "Publication outcome does not match committed asset rows",
        );
    }
    if (
      (result.predecessor?.id ?? null) !== item.entry.previousAssetId ||
      (outcome.kind === "published" &&
        (result.successor?.id !== item.entry.assetId ||
          result.successor.state !== "published")) ||
      (outcome.kind === "compensated" &&
        result.predecessor !== null &&
        result.predecessor.state !== "published")
    )
      throw new Error("Publication outcome lifecycle is inconsistent");
  }
}

async function readSnapshot(
  tx: Prisma.TransactionClient,
  assetId: string,
  budget: PublicationAuthorityReadBudget | undefined,
  snapshots: LockedPublicationSnapshots | undefined,
) {
  return snapshots === undefined
    ? snapshotPublicationAsset(tx, assetId, budget)
    : readLockedPublicationSnapshot(tx, assetId, budget, snapshots);
}
