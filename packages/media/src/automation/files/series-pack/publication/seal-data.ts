import { z } from "zod";
import type { Prisma } from "#generated/prisma/client.ts";
import type { FileContext } from "#automation/files/types.ts";
import { FileGuardError } from "#automation/files/types.ts";
import type { MediaAttemptOperation } from "#shared/automation.ts";
import {
  SeriesPackPublicationSealInputV1Schema,
  SeriesPackPublicationPhysicalResultV1Schema,
  type SeriesPackPublicationOutcomeV3,
} from "#shared/acquisition/series-pack-publication-v1.ts";
import type { PublicationAuthorityReadBudget } from "#infrastructure/publication-proof/read-budget.ts";
import { loadSeriesPackPublicationRecordV1 } from "#infrastructure/acquisition-identity/series-pack/publication/store.ts";
import { requirePublicationExecution } from "#automation/publication-proof/invocation.ts";
import { identityHash } from "#infrastructure/acquisition-identity/snapshot.ts";
import { canonicalJson } from "#migration/profile-import.ts";

export function seriesPackSealPayload(
  input: { attemptId: string; operationId: string },
  intentHash: string,
  outcome: SeriesPackPublicationOutcomeV3,
) {
  return {
    schemaVersion: 1,
    kind: "seal_series_pack_publication_v1",
    attemptId: input.attemptId,
    operationId: input.operationId,
    intentHash,
    outcome,
    outcomeHash: identityHash(outcome),
    raw: canonicalJson(z.json().parse(outcome)),
  };
}

export function seriesPackSealOperationData(
  sealOperationId: string,
  payload: ReturnType<typeof seriesPackSealPayload>,
) {
  return {
    id: sealOperationId,
    kind: payload.kind,
    targetId: payload.attemptId,
    userId: null,
    status: "completed",
    idempotencyKey: `series-pack-publication-seal-v1:${payload.attemptId}`,
    payload: z.record(z.string(), z.json()).parse(payload),
  } satisfies Prisma.OperationUncheckedCreateInput;
}

export function seriesPackSealOutcomeData(
  payload: ReturnType<typeof seriesPackSealPayload>,
) {
  return {
    outcome: z.record(z.string(), z.json()).parse(payload.outcome),
    outcomeHash: payload.outcomeHash,
  };
}

export async function loadSeriesPackSealParentV1(
  initial: FileContext,
  raw: MediaAttemptOperation,
  budget: PublicationAuthorityReadBudget,
  outcome: {
    expectedKind: "compensated" | "published";
    mismatchError: string;
  },
) {
  const execution = requirePublicationExecution(
    initial.publicationExecution?.(),
  );
  const fixed = { ...initial, publicationExecution: () => execution };
  const input = SeriesPackPublicationSealInputV1Schema.parse(raw);
  const parent = await loadSeriesPackPublicationRecordV1(
    initial.db,
    input.attemptId,
    budget,
  );
  if (parent === null)
    throw new FileGuardError("publication_preparation_required");
  if (
    parent.reference.intent.seriesPackPublication.coordinatorOperationId !==
    input.operationId
  )
    throw new FileGuardError("acquisition_obsolete");
  if (parent.outcome !== null) {
    if (parent.outcome.kind !== outcome.expectedKind)
      throw new FileGuardError(outcome.mismatchError);
    return { fixed, input, parent, alreadySealed: true as const };
  }
  return { fixed, input, parent, alreadySealed: false as const };
}

export async function writeSeriesPackSealOutcomeV1(
  tx: Prisma.TransactionClient,
  input: {
    sealOperationId: string;
    request: { attemptId: string; operationId: string };
    transitionId: string;
    intentHash: string;
    outcome: SeriesPackPublicationOutcomeV3;
  },
) {
  const payload = seriesPackSealPayload(
    input.request,
    input.intentHash,
    input.outcome,
  );
  await tx.operation.create({
    data: seriesPackSealOperationData(input.sealOperationId, payload),
  });
  await tx.mediaPublicationTransition.update({
    where: { id: input.transitionId },
    data: seriesPackSealOutcomeData(payload),
  });
}

export function buildSeriesPackBatchPayloadV1<TCommand extends object>(
  command: TCommand,
) {
  return {
    schemaVersion: 1 as const,
    command,
    commandHash: identityHash(command),
    raw: canonicalJson(z.json().parse(command)),
  };
}

export async function createSeriesPackBatchOperationV1(
  tx: Prisma.TransactionClient,
  input: {
    kind: string;
    attemptId: string;
    idempotencyKey: string;
    payload: { commandHash: string } & Record<string, unknown>;
    effects: unknown;
    entries: unknown;
  },
) {
  const completion = {
    schemaVersion: 1,
    commandHash: input.payload.commandHash,
    effects: input.effects,
    entries: input.entries,
    completedAt: new Date().toISOString(),
  };
  const settled = SeriesPackPublicationPhysicalResultV1Schema.parse({
    schemaVersion: 1,
    completion,
    completionHash: identityHash(completion),
    raw: canonicalJson(z.json().parse(completion)),
  });
  return await tx.operation.create({
    data: {
      kind: input.kind,
      targetId: input.attemptId,
      userId: null,
      status: "completed",
      idempotencyKey: input.idempotencyKey,
      payload: z.record(z.string(), z.json()).parse(input.payload),
      result: z.record(z.string(), z.json()).parse(settled),
    },
  });
}
