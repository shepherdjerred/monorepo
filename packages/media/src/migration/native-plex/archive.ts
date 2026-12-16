import { readCompletedNativeArchiveCleanup } from "#infrastructure/plex-binding/native/native-archive-ack.ts";
import {
  archiveProtectionReason,
  markNativeArchiveContinuationProtected,
} from "#migration/native-archive/activities.ts";
import {
  NativeArchiveContinuationSchema,
  CleanupNativeArchiveInputSchema,
  type NativeArchiveNetworkActivities,
} from "#shared/native-recovery/archive.ts";
import type { PlexBindingExecution } from "#shared/plex-binding/activities.ts";
import type { NativePlexContext } from "./producer.ts";
import { observePairedContinuation } from "./paired-continuation.ts";

export function observePairedArchiveCleanup(
  context: NativePlexContext,
  raw: Parameters<
    NativeArchiveNetworkActivities["observeNativeArchiveCleanup"]
  >[0],
  execution: PlexBindingExecution,
): ReturnType<NativeArchiveNetworkActivities["observeNativeArchiveCleanup"]> {
  execution.assertActive();
  const input = CleanupNativeArchiveInputSchema.parse(raw);
  return observePairedContinuation({
    context,
    input,
    execution,
    readCompleted: async (tx, budget) =>
      (await readCompletedNativeArchiveCleanup(tx, input, budget)) === true
        ? { status: "cleaned" as const }
        : null,
    findRow: () =>
      context.db.nativeArchiveCleanupContinuation.findUniqueOrThrow({
        where: { id: input.continuationId },
      }),
    descriptorChangedMessage: "Archive coordinator or raw descriptor changed",
    parseMediaIds: (rawDescriptor) =>
      NativeArchiveContinuationSchema.parse(rawDescriptor).scope.media.map(
        (media) => media.id,
      ),
    readyResult: { status: "ready" as const },
    protectionReason: archiveProtectionReason,
    markProtected: () =>
      markNativeArchiveContinuationProtected(context.db, input),
    protectedResult: (reason) => ({ status: "protected" as const, reason }),
  });
}
