import type { Prisma } from "#generated/prisma/client.ts";
import {
  lockCanonicalMedia,
  lockDefaultScopes,
  lockExistingDefaultTargets,
} from "#infrastructure/editions/locks.ts";
import { defaultScope } from "#shared/editions/scope.ts";
import { lockEffectiveRequests } from "#infrastructure/request-claims.ts";
import { deliveryInclude, eventMediaIds } from "./message.ts";
import { lockSubtitlePolicies } from "#infrastructure/subtitle-policy.ts";
import {
  lockBoundCohortRows,
  type BoundMediaCohort,
} from "#automation/retention/binding.ts";

/** Match Keep/unwatch and root-cancellation ordering before locking delivery authority. */
export async function lockDelivery(
  tx: Prisma.TransactionClient,
  id: string,
  binding?: { cohort: BoundMediaCohort },
) {
  const snapshot = await tx.notificationDelivery.findUniqueOrThrow({
    where: { id },
    include: deliveryInclude,
  });
  const mediaIds = [
    ...new Set([
      ...eventMediaIds(snapshot),
      ...(binding?.cohort.mediaIds ?? []),
    ]),
  ].sort();
  await lockCanonicalMedia(tx, mediaIds);
  await lockExistingDefaultTargets(tx, mediaIds);
  // Only a movie or an episode always has a target. A series or season has one
  // when Media follows it, and a message about it needs none.
  const playable = await tx.mediaItem.findMany({
    where: { id: { in: mediaIds }, kind: { in: ["movie", "episode"] } },
    select: { id: true },
  });
  await lockDefaultScopes(
    tx,
    playable.map(({ id: mediaId }) => defaultScope(mediaId)),
    { createMissing: false },
  );
  await lockEffectiveRequests(tx, mediaIds);
  await tx.$queryRaw`SELECT id FROM "MediaRuntimeState" WHERE id = 'singleton' FOR SHARE`;
  if (snapshot.event.kind === "subtitles_ready") await lockSubtitlePolicies(tx);
  if (binding !== undefined) {
    await lockBoundCohortRows(tx, binding.cohort);
  }
  await tx.$queryRaw`SELECT id FROM "MediaUser" WHERE id = ${snapshot.userId} FOR SHARE`;
  await tx.$queryRaw`SELECT "userId" FROM "NotificationPreference" WHERE "userId" = ${snapshot.userId} FOR SHARE`;
  await tx.$queryRaw`SELECT id FROM "NotificationDelivery" WHERE id = ${id} FOR UPDATE`;
  return await tx.notificationDelivery.findUniqueOrThrow({
    where: { id },
    include: deliveryInclude,
  });
}
