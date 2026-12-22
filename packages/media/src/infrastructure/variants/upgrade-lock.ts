import type { MediaActor } from "#application/auth.ts";
import { MediaError, requireOwner } from "#application/errors.ts";
import type { Database } from "#infrastructure/database.ts";
import {
  lockCanonicalMedia,
  lockDefaultScopes,
} from "#infrastructure/editions/locks.ts";
import { targetWhere } from "#infrastructure/editions/targets.ts";
import { defaultScope } from "#shared/editions/scope.ts";
import {
  UpgradeLockResponseSchema,
  type UpgradeLockResponse,
} from "#shared/variants/contract.ts";

/**
 * Owner-only toggle that locks or unlocks automatic quality upgrades on a
 * movie or series (and its current published assets).
 */
export async function setMediaUpgradeLock(
  db: Database,
  actor: MediaActor,
  mediaId: string,
  upgradeLocked: boolean,
): Promise<UpgradeLockResponse> {
  requireOwner(actor);
  return db.$transaction(async (tx) => {
    await lockCanonicalMedia(tx, [mediaId]);
    const media = await tx.mediaItem.findUnique({
      where: { id: mediaId },
      select: { id: true },
    });
    if (media === null) {
      throw new MediaError("media_not_found", "Media item does not exist", 404);
    }
    const targets = await lockDefaultScopes(tx, [defaultScope(mediaId)], {
      createMissing: true,
    });
    const existed = targets[0]?.existed === true;
    const intent = await tx.mediaIntent.upsert({
      where: targetWhere(defaultScope(mediaId)),
      create: {
        mediaId,
        upgradeLocked,
        version: 1,
      },
      update: {
        upgradeLocked,
        version: existed ? { increment: 1 } : 1,
      },
      select: { upgradeLocked: true, version: true },
    });
    const currentCoverage = await tx.assetCoverage.findMany({
      where: { mediaId, edition: "default", current: true },
      select: { assetId: true },
    });
    if (currentCoverage.length > 0) {
      await tx.libraryAsset.updateMany({
        where: { id: { in: currentCoverage.map((row) => row.assetId) } },
        data: { upgradeLocked, version: { increment: 1 } },
      });
    }
    await tx.mediaItem.update({
      where: { id: mediaId },
      data: { version: { increment: 1 } },
    });
    await tx.applicationEvent.create({
      data: {
        mediaId,
        actorId: actor.id,
        kind: "upgrade_lock_updated",
        payload: { upgradeLocked },
      },
    });
    return UpgradeLockResponseSchema.parse({
      mediaId,
      upgradeLocked: intent.upgradeLocked,
      version: intent.version,
    });
  });
}
