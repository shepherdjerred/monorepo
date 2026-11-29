import { DeliveryError } from "#domain/error.ts";
import { z } from "zod";
import {
  frozenImageRefreshShape,
  refineFrozenTargets,
} from "#shared/image-refresh/image-refresh-frozen.ts";
import type { Database } from "#infrastructure/database.ts";
import { lock, required } from "#infrastructure/delivery-records.ts";

export type ImageRefreshSourceInput = {
  requestId: string;
  sourceRevision: string;
  sourceCiUrl: string;
};
export type ImageRefreshIntentInput = ImageRefreshSourceInput & {
  serviceId: string;
};

/** Server-produced snapshot; callers never choose these values. */
export const ImageRefreshFrozenInputSchema = z
  .object(frozenImageRefreshShape)
  .strict()
  .superRefine(refineFrozenTargets);

/** A request reserves the sole active slot until independently settled. */
export async function createImageRefreshIntent(
  database: Database,
  input: ImageRefreshIntentInput,
  principalId: string,
  ...dependencies: [
    verifySource: (input: ImageRefreshIntentInput) => Promise<void>,
    freeze: (input: ImageRefreshIntentInput) => Promise<unknown>,
  ]
) {
  const [verifySource, freeze] = dependencies;
  const replay = await database.imageRefreshIntent.findUnique({
    where: { id: input.requestId },
  });
  if (replay !== null) {
    if (
      replay.sourceRevision !== input.sourceRevision ||
      replay.sourceCiUrl !== input.sourceCiUrl ||
      replay.serviceId !== input.serviceId ||
      replay.requestedBy !== principalId
    )
      throw new DeliveryError(
        "CONFLICT",
        "Image refresh request ID is already in use",
      );
    return replay;
  }
  await verifySource(input);
  const frozen = ImageRefreshFrozenInputSchema.parse(await freeze(input));
  const sourcePipeline = /^\/repos\/\d+\/pipeline\/(\d+)\/?$/u.exec(
    new URL(input.sourceCiUrl).pathname,
  )?.[1];
  if (
    sourcePipeline === undefined ||
    Number(sourcePipeline) !== frozen.sourcePipelineNumber
  )
    throw new DeliveryError(
      "INVALID",
      "Frozen source pipeline differs from its verified CI URL",
    );
  return database.$transaction(async (tx) => {
    await lock(tx, "image-refresh-intents");
    const existing = await tx.imageRefreshIntent.findUnique({
      where: { id: input.requestId },
    });
    if (existing !== null) {
      if (
        existing.sourceRevision !== input.sourceRevision ||
        existing.sourceCiUrl !== input.sourceCiUrl ||
        existing.serviceId !== input.serviceId ||
        existing.requestedBy !== principalId
      )
        throw new DeliveryError(
          "CONFLICT",
          "Image refresh request ID is already in use",
        );
      return existing;
    }
    if (
      (await tx.imageRefreshIntent.findFirst({
        where: { state: { in: ["requested", "bound"] } },
      })) !== null
    )
      throw new DeliveryError("CONFLICT", "An image refresh is already active");
    return tx.imageRefreshIntent.create({
      data: {
        id: input.requestId,
        serviceId: input.serviceId,
        sourceRevision: input.sourceRevision,
        sourceCiUrl: input.sourceCiUrl,
        ...frozen,
        requestedBy: principalId,
      },
    });
  });
}

export async function readImageRefreshIntent(database: Database, id: string) {
  return required(
    await database.imageRefreshIntent.findUnique({ where: { id } }),
    "Image refresh intent",
  );
}

/** Fences a Job that has not been bound; it can no longer obtain an attestation. */
export async function cancelUnboundImageRefresh(
  database: Database,
  id: string,
  principalId: string,
) {
  return database.$transaction(async (tx) => {
    await lock(tx, "image-refresh-intents");
    const intent = required(
      await tx.imageRefreshIntent.findUnique({ where: { id } }),
      "Image refresh intent",
    );
    if (intent.requestedBy !== principalId)
      throw new DeliveryError(
        "FORBIDDEN",
        "Only the image refresh owner can cancel it",
      );
    if (intent.state === "canceled") return intent;
    if (intent.state !== "requested" || intent.jobUid !== null)
      throw new DeliveryError(
        "CONFLICT",
        "Only an unbound image refresh can be canceled",
      );
    return tx.imageRefreshIntent.update({
      where: { id },
      data: { state: "canceled" },
    });
  });
}

export type ImageRefreshJobReceipt = {
  namespace: string;
  name: string;
  uid: string;
  specFingerprint: string;
  requestId: string;
};

/** Bind only a natively observed Job matching the server-frozen recipe and source. */
export async function bindImageRefreshJob(
  database: Database,
  id: string,
  receipt: ImageRefreshJobReceipt,
  ...dependencies: [
    principalId: string,
    verify: (
      intent: Awaited<ReturnType<typeof readImageRefreshIntent>>,
      receipt: ImageRefreshJobReceipt,
    ) => Promise<void>,
  ]
) {
  const [principalId, verify] = dependencies;
  const intent = await readImageRefreshIntent(database, id);
  if (intent.requestedBy !== principalId)
    throw new DeliveryError(
      "FORBIDDEN",
      "Only the image refresh owner can bind its Job",
    );
  if (receipt.requestId !== id)
    throw new DeliveryError("INVALID", "Job receipt names a different request");
  if (intent.state !== "requested" && intent.state !== "bound")
    throw new DeliveryError("CONFLICT", "Image refresh is no longer active");
  if (
    intent.jobUid !== null &&
    (intent.jobUid !== receipt.uid ||
      intent.jobName !== receipt.name ||
      intent.jobNamespace !== receipt.namespace ||
      intent.specFingerprint !== receipt.specFingerprint)
  )
    throw new DeliveryError(
      "CONFLICT",
      "Image refresh is bound to a different Job",
    );
  if (intent.state === "bound" && intent.jobUid === receipt.uid) return intent;
  await verify(intent, receipt);
  return database.$transaction(async (tx) => {
    await lock(tx, "image-refresh-intents");
    const current = required(
      await tx.imageRefreshIntent.findUnique({ where: { id } }),
      "Image refresh intent",
    );
    if (
      current.requestedBy !== principalId ||
      !["requested", "bound"].includes(current.state) ||
      (current.jobUid !== null &&
        (current.jobUid !== receipt.uid ||
          current.jobName !== receipt.name ||
          current.jobNamespace !== receipt.namespace ||
          current.specFingerprint !== receipt.specFingerprint))
    )
      throw new DeliveryError(
        "CONFLICT",
        "Image refresh changed before Job binding",
      );
    if (current.jobUid === receipt.uid) return current;
    return tx.imageRefreshIntent.update({
      where: { id },
      data: {
        jobNamespace: receipt.namespace,
        jobName: receipt.name,
        jobUid: receipt.uid,
        specFingerprint: receipt.specFingerprint,
        state: "bound",
      },
    });
  });
}
