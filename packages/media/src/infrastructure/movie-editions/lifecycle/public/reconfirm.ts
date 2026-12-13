import type { Prisma } from "#generated/prisma/client.ts";
import { reviewMovieChoice } from "#infrastructure/movie-editions/authority.ts";
import { movieCommandConflict } from "#infrastructure/movie-editions/locks.ts";
import { bindPlexTransactionDeadline } from "#infrastructure/plex-binding/freshness.ts";
import { requestedMovieOperationV4 } from "#infrastructure/movie-editions/lifecycle/requested-operation.ts";
import { commandAutomationEpoch } from "#infrastructure/handoff/authority.ts";

/** Acknowledgement changes only the authority pointer. No new demand, policy, or play history. */
export async function reconfirmMovieChoice(
  tx: Prisma.TransactionClient,
  input: Parameters<typeof reviewMovieChoice>[1] & { confirmation: string },
) {
  const reviewed = await reviewMovieChoice(tx, input);
  if (reviewed === null || reviewed.confirmation !== input.confirmation)
    throw movieCommandConflict();
  const { request, choice, authority, identity } = reviewed;
  const where = {
    mediaId_edition: { mediaId: request.mediaId, edition: request.edition },
  };
  const hold = await tx.recoveryHold.findUnique({ where });
  if (
    hold?.releasedAt === null ||
    reviewed.target.automationEpoch !== (await commandAutomationEpoch(tx)) ||
    (await tx.acquisitionReservation.findUnique({ where })) !== null
  )
    throw movieCommandConflict();
  await bindPlexTransactionDeadline(tx, identity.freshness);
  const next = await tx.movieEditionChoice.create({
    data: {
      requestId: request.id,
      choiceRevision: choice.choiceRevision + 1,
      actorId: input.actorId,
      subjectUserId: request.userId,
      rootMediaId: request.mediaId,
      edition: request.edition,
      definitionVersion: choice.definitionVersion,
      registryVersion: choice.registryVersion,
      requestVersionAtChoice: request.version + 1,
      authority,
    },
  });
  const updated = await tx.mediaRequest.update({
    where: {
      id: request.id,
      version: request.version,
      movieEditionChoiceId: choice.id,
    },
    data: {
      movieEditionChoiceId: next.id,
      movieEditionChoiceRevision: next.choiceRevision,
      version: { increment: 1 },
    },
  });
  await tx.applicationEvent.create({
    data: {
      mediaId: request.mediaId,
      actorId: input.actorId,
      kind: "movie_edition_reconfirmed",
      payload: {
        requestId: request.id,
        edition: request.edition,
        previousChoiceId: choice.id,
        choiceId: next.id,
      },
    },
  });
  const command = await requestedMovieOperationV4(tx, {
    scope: reviewed.scope,
    generation: reviewed.target.generation,
    request: updated,
  });
  if (command.kind !== "reconcile_movie_edition_v4")
    throw movieCommandConflict();
  return { freshness: identity.freshness, reconfirmation: command };
}
