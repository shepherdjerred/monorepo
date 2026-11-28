import type { MediaRequest, Prisma } from "#generated/prisma/client.ts";
import { sponsorClaim } from "#infrastructure/action-guards.ts";
import { targetWhere } from "#infrastructure/editions/targets.ts";
import { defaultScope } from "#shared/editions/scope.ts";

type Coverage = {
  mediaIds: string[];
  profileId: string;
  epoch: number;
  newTargetIds: ReadonlySet<string>;
};

export async function canClaimCoverage(
  tx: Prisma.TransactionClient,
  input: Coverage,
) {
  const reservations = await tx.acquisitionReservation.count({
    where: { mediaId: { in: input.mediaIds }, edition: "default" },
  });
  const intents = await tx.mediaIntent.findMany({
    where: { edition: "default", mediaId: { in: input.mediaIds } },
  });
  return (
    reservations === 0 &&
    intents.every(
      (intent) =>
        (input.newTargetIds.has(intent.mediaId) ||
          intent.automationEpoch === input.epoch) &&
        intent.intentionallyRemovedAt === null &&
        (intent.profileId === null || intent.profileId === input.profileId),
    )
  );
}

export async function claimCoverage(
  tx: Prisma.TransactionClient,
  input: Coverage & { primaryId: string; sponsor: MediaRequest | null },
) {
  if (!(await canClaimCoverage(tx, input))) return null;
  const generations: Record<string, number> = {};
  for (const mediaId of input.mediaIds) {
    await tx.mediaItem.update({
      where: { id: mediaId },
      data: { version: { increment: 1 } },
    });
    const claimed = await tx.mediaIntent.update({
      where: targetWhere(defaultScope(mediaId)),
      data: {
        desiredPresence: true,
        profileId: input.profileId,
        ...(input.newTargetIds.has(mediaId)
          ? {
              generation: 1,
              version: 0,
              automationEpoch: input.epoch,
              monitoring: true,
            }
          : {}),
      },
    });
    generations[mediaId] = claimed.generation;
    if (mediaId !== input.primaryId && input.sponsor !== null)
      await sponsorClaim(tx, input.sponsor.userId, input.sponsor.id, {
        mediaId,
        subtitleLanguages: input.sponsor.subtitleLanguages,
      });
  }
  return generations;
}
