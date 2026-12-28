import type { MediaAutomationContext } from "#automation/context.ts";
import { queueOperation, serializable } from "#automation/store.ts";
import { assertDefaultEdition } from "#shared/editions/scope.ts";
import { FilePlanSchema } from "#automation/files/types.ts";
import { recordsOwned } from "#infrastructure/runtime/record-ownership.ts";
import { mirrorDefaultAvailability } from "#infrastructure/editions/availability.ts";
import { queueCurrentSubtitleTargets } from "#automation/subtitles/queue.ts";
import { findPlexBindingsForMediaIds } from "#infrastructure/plex-binding/store.ts";
import { PlexBindingProtection } from "#infrastructure/plex-binding/errors.ts";

export function planCoveredMediaIds(attempt: {
  mediaIds: string[];
  filePlan: unknown;
}): string[] {
  if (attempt.filePlan === null || attempt.filePlan === undefined)
    return attempt.mediaIds;
  const covered = FilePlanSchema.parse(attempt.filePlan).flatMap(
    (entry) => entry.mediaIds,
  );
  return covered.length > 0 ? covered : attempt.mediaIds;
}

export async function finalize(
  context: MediaAutomationContext,
  attemptId: string,
): Promise<void> {
  const execution = context.plexBindingExecution();
  execution.signal.throwIfAborted();
  const attempt = await context.db.acquisitionAttempt.findUniqueOrThrow({
    where: { id: attemptId },
  });
  assertDefaultEdition(attempt.edition);
  const coveredMediaIds = planCoveredMediaIds(attempt);
  const coveredSet = new Set(coveredMediaIds);
  const uncoveredMediaIds = attempt.mediaIds.filter(
    (id) => !coveredSet.has(id),
  );
  await serializable(context.db, async (tx) => {
    if (!(await recordsOwned(tx, { mediaIds: coveredMediaIds })))
      throw new Error("Finalization ownership authority changed");
    const media = await tx.mediaItem.findMany({
      where: { id: { in: coveredMediaIds } },
    });
    if (media.some((item) => item.availability !== "available"))
      throw new Error("Cannot finalize media not verified in Plex");
    const coverages = await tx.assetCoverage.findMany({
      where: {
        mediaId: { in: coveredMediaIds },
        current: true,
        edition: "default",
      },
    });
    const bindings = await findPlexBindingsForMediaIds(
      tx,
      coveredMediaIds,
      context.serverMachineId,
    );
    const bindingByMedia = new Map(
      bindings.map((binding) => [binding.mediaId, binding]),
    );
    for (const coverage of coverages) {
      const binding = bindingByMedia.get(coverage.mediaId);
      if (binding === undefined || binding.assetId !== coverage.assetId)
        throw new PlexBindingProtection("missing_binding");
    }
    await tx.acquisitionAttempt.update({
      where: { id: attempt.id },
      data: { state: "completed" },
    });
    await tx.acquisitionReservation.deleteMany({
      where: { attemptId: attempt.id, edition: "default" },
    });
    if (uncoveredMediaIds.length > 0) {
      const released = await tx.mediaItem.updateManyAndReturn({
        where: {
          id: { in: uncoveredMediaIds },
          availability: "downloading",
        },
        data: { availability: "wanted" },
        select: { id: true },
      });
      const releasedIds = released.map((item) => item.id);
      if (releasedIds.length > 0)
        await mirrorDefaultAvailability(tx, releasedIds, "wanted");
    }
    if (attempt.torrentId !== null)
      await queueOperation(tx, {
        key: `seed:${attempt.torrentId}`,
        kind: "maintain_torrent",
        targetId: attempt.torrentId,
        payload: { torrentId: attempt.torrentId },
      });
    for (const assetId of new Set(coverages.map((item) => item.assetId)))
      await queueCurrentSubtitleTargets(tx, {
        assetId,
      });
    execution.signal.throwIfAborted();
  });
}
