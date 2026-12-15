import { readCompletedNativeCompensationState } from "#infrastructure/native-compensation/state.ts";
import {
  compensationProtectionReason,
  markNativeCompensationContinuationProtected,
} from "#migration/native-compensation/activities.ts";
import { NativeCompensationDescriptorSchema } from "#shared/native-recovery/compensation.ts";
import {
  NativeCompensationActivityInputSchema,
  type NativeCompensationNetworkActivities,
} from "#shared/native-recovery/compensation-runtime.ts";
import type { PlexBindingExecution } from "#shared/plex-binding/activities.ts";
import type { NativePlexContext } from "./producer.ts";
import { observePairedContinuation } from "./paired-continuation.ts";

export function observePairedCompensationExecution(
  context: NativePlexContext,
  raw: Parameters<
    NativeCompensationNetworkActivities["observeNativeCompensationExecution"]
  >[0],
  execution: PlexBindingExecution,
): ReturnType<
  NativeCompensationNetworkActivities["observeNativeCompensationExecution"]
> {
  execution.assertActive();
  const input = NativeCompensationActivityInputSchema.parse(raw);
  return observePairedContinuation({
    context,
    input,
    execution,
    readCompleted: async (tx, budget) => {
      const completed = await readCompletedNativeCompensationState(
        tx,
        input,
        budget,
      );
      return completed?.state === "compensated"
        ? { status: "compensated" as const, reason: null }
        : null;
    },
    findRow: () =>
      context.db.nativePublicationCompensationContinuation.findUniqueOrThrow({
        where: { id: input.continuationId },
      }),
    descriptorChangedMessage:
      "Compensation coordinator or raw descriptor changed",
    parseMediaIds: (rawDescriptor) =>
      NativeCompensationDescriptorSchema.parse(rawDescriptor).scope.media.map(
        (media) => media.id,
      ),
    readyResult: { status: "ready" as const, reason: null },
    protectionReason: compensationProtectionReason,
    markProtected: () =>
      markNativeCompensationContinuationProtected(context.db, input),
    protectedResult: (reason) => ({ status: "protected" as const, reason }),
  });
}
