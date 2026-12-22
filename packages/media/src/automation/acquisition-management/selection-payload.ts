import { z } from "zod";
import type { Prisma } from "#generated/prisma/client.ts";

export type ManualReservationOverride = {
  selectedReleaseId?: string | undefined;
  force?: boolean | undefined;
};

const SelectionPayloadSchema = z.object({
  releaseId: z.string().optional(),
  feedSourceId: z.uuid().optional(),
  identityDecision: z.unknown().optional(),
  force: z.boolean().optional(),
  manualGrab: z.boolean().optional(),
});

export function parseSelectionPayload(payload: unknown) {
  return SelectionPayloadSchema.parse(payload);
}

export function manualOverrideFor(
  operationKind: string,
  selection: z.infer<typeof SelectionPayloadSchema>,
): ManualReservationOverride {
  const selectedReleaseId =
    operationKind === "acquire_release" || selection.manualGrab === true
      ? selection.releaseId
      : undefined;
  return { selectedReleaseId, force: selection.force === true };
}

export function noReleaseResult(availability: string) {
  return {
    status:
      availability === "available"
        ? ("available" as const)
        : ("waiting" as const),
    attemptId: null,
    reason: "no_acceptable_release",
  };
}

export function reservationResult(attemptId: string | null) {
  return {
    status: attemptId === null ? ("waiting" as const) : ("acquire" as const),
    attemptId,
    reason: null,
  };
}

export async function removeUnclaimedTargets(
  tx: Prisma.TransactionClient,
  ids: ReadonlySet<string>,
): Promise<void> {
  if (ids.size === 0) return;
  const removed = await tx.mediaIntent.deleteMany({
    where: {
      mediaId: { in: [...ids] },
      edition: "default",
      generation: 0,
      version: 0,
      automationEpoch: -1,
      desiredPresence: false,
      monitoring: false,
      profileId: null,
      intentionallyRemovedAt: null,
    },
  });
  if (removed.count !== ids.size)
    throw new Error("Fresh reservation target changed before cleanup");
}
