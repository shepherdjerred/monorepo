import { z } from "zod";
import { assertDefaultEdition } from "#shared/editions/scope.ts";
import type {
  AcquisitionAttempt,
  Operation,
  Prisma,
} from "#generated/prisma/client.ts";
import { queueLifecycleNotifications } from "./events.ts";
import {
  acquisitionCommand,
  automaticCommand,
  interventionReason,
  needsOwnerReview,
  ownerInterventionKey,
} from "./intervention-policy.ts";

export async function queueIntervention(
  tx: Prisma.TransactionClient,
  operationId: string,
): Promise<void> {
  const operation = await tx.operation.findUniqueOrThrow({
    where: { id: operationId },
  });
  if (
    operation.kind === "deliver_notification" ||
    operation.kind === "refresh_catalog" ||
    operation.kind.startsWith("plex_exclusion_")
  )
    return;
  const attempt = await tx.acquisitionAttempt.findFirst({
    where: { OR: [{ operationId }, { coordinatorOperationId: operationId }] },
  });
  if (
    ["reconcile_movie_edition_v4", "acquire_movie_edition_v4"].includes(
      operation.kind,
    )
  ) {
    const { queueMovieInterventionV4 } =
      await import("#automation/movie-editions/notifications/intervention/producer.ts");
    await queueMovieInterventionV4(tx, operation, attempt?.id);
    return;
  }
  await queueOrdinaryIntervention(tx, operation, attempt);
}

async function queueOrdinaryIntervention(
  tx: Prisma.TransactionClient,
  operation: Operation,
  attempt: AcquisitionAttempt | null,
) {
  if (attempt !== null) assertDefaultEdition(attempt.edition);
  const operationId = operation.id;
  const acquisition = acquisitionCommand(operation);
  const automatic = acquisition && automaticCommand(operation);
  if (
    automatic &&
    !needsOwnerReview(operation.status, interventionReason(operation))
  )
    return;
  const birth = z
    .object({
      recoveryEpoch: z.number().int().optional(),
      mediaId: z.string().optional(),
      generation: z.int().nonnegative().optional(),
    })
    .parse(operation.payload);
  const epoch = attempt?.recoveryEpoch ?? birth.recoveryEpoch ?? -1;
  const ids =
    attempt?.mediaIds ?? (birth.mediaId === undefined ? [] : [birth.mediaId]);
  const intents = await tx.mediaIntent.findMany({
    where: { mediaId: { in: ids }, edition: "default" },
    orderBy: { mediaId: "asc" },
  });
  if (
    automatic &&
    intents.some(
      (intent) =>
        intent.automationEpoch !== epoch ||
        (intent.mediaId === birth.mediaId &&
          birth.generation !== undefined &&
          intent.generation !== birth.generation),
    )
  )
    return;
  const items = intents.map((intent) => ({
    mediaId: intent.mediaId,
    generation: intent.generation,
  }));
  if (acquisition && !automatic && items.length > 0)
    await queueLifecycleNotifications(tx, {
      key: `intervention:${operationId}`,
      kind: "acquisition_failed",
      epoch,
      items,
      operationId,
    });
  const key = automatic
    ? ownerInterventionKey(operation, {
        attemptId: attempt?.id ?? null,
        epoch,
        items,
      })
    : `owner-intervention:${operationId}`;
  await queueLifecycleNotifications(tx, {
    key,
    kind: "system_intervention",
    epoch,
    items,
    ownerOnly: true,
    operationId,
  });
}
