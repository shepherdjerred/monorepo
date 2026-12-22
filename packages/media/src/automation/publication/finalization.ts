import type { MediaAutomationContext } from "#automation/context.ts";
import { queueOperation, serializable } from "#automation/store.ts";
import { assertDefaultEdition } from "#shared/editions/scope.ts";
import {
  lockRuntimeAuthority,
  recordsAuthorized,
} from "#infrastructure/runtime/authority.ts";
import { queueCurrentSubtitleTargets } from "#automation/subtitles/queue.ts";
import { findPlexBindingsForMediaIds } from "#infrastructure/plex-binding/store.ts";
import { PlexBindingProtection } from "#infrastructure/plex-binding/errors.ts";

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
  await serializable(context.db, async (tx) => {
    if (
      !(await lockRuntimeAuthority(tx, attempt.recoveryEpoch)) ||
      !(await recordsAuthorized(tx, {
        epoch: attempt.recoveryEpoch,
        mediaIds: attempt.mediaIds,
      }))
    )
      throw new Error("Finalization ownership authority changed");
    await tx.$queryRaw`SELECT id FROM "MediaRuntimeState" WHERE id = 'singleton' FOR SHARE`;
    const runtime = await tx.mediaRuntimeState.findUniqueOrThrow({
      where: { id: "singleton" },
    });
    if (
      runtime.mode !== "active" ||
      runtime.recoveryEpoch !== attempt.recoveryEpoch
    )
      throw new Error("Finalization recovery epoch changed");
    const media = await tx.mediaItem.findMany({
      where: { id: { in: attempt.mediaIds } },
    });
    if (media.some((item) => item.availability !== "available"))
      throw new Error("Cannot finalize media not verified in Plex");
    const coverages = await tx.assetCoverage.findMany({
      where: {
        mediaId: { in: attempt.mediaIds },
        current: true,
        edition: "default",
      },
    });
    const bindings = await findPlexBindingsForMediaIds(
      tx,
      attempt.mediaIds,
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
        epoch: attempt.recoveryEpoch,
      });
    execution.signal.throwIfAborted();
  });
}
