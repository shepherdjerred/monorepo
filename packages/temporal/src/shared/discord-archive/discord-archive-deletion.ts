import { compareSnowflakes } from "./discord-archive-projection.ts";
import type { CurrentMessage } from "./discord-archive-schemas.ts";

export type DeletionDetection = {
  /** Message IDs the complete traversal returned from Discord. */
  observedMessageIds: ReadonlySet<string>;
  /**
   * The traversal proved every message from this ID upward (inclusive) was
   * returned if it exists, so an unobserved message above it is gone. `null`
   * means the traversal covered the channel from its first message.
   */
  provenContiguousFrom: string | null;
  detectedAt: string;
  detectedInSnapshotId: string;
};

/**
 * Marks stored messages that a complete traversal proves Discord no longer
 * has. Already-deleted rows keep their original mark, and rows at or below the
 * proven bound are never touched.
 */
export function markDeletedMessages(
  projection: readonly CurrentMessage[],
  detection: DeletionDetection,
): { projection: CurrentMessage[]; newlyDeletedCount: number } {
  let newlyDeletedCount = 0;
  const marked = projection.map((message) => {
    if (
      message.deletion !== null ||
      detection.observedMessageIds.has(message.messageId) ||
      (detection.provenContiguousFrom !== null &&
        compareSnowflakes(message.messageId, detection.provenContiguousFrom) <=
          0)
    ) {
      return message;
    }
    newlyDeletedCount += 1;
    return {
      ...message,
      deletion: {
        detectedAt: detection.detectedAt,
        detectedInSnapshotId: detection.detectedInSnapshotId,
      },
    };
  });
  return { projection: marked, newlyDeletedCount };
}

/**
 * The lower bound a daily overlap traversal proves contiguous. An empty
 * terminal page means the traversal reached the start of the channel, so the
 * whole channel is proven; a cutoff stop proves only down to the oldest
 * message it observed.
 */
export function overlapProvenContiguousFrom(input: {
  stoppedBecause: "cutoff-reached" | "empty-channel";
  oldestObservedMessageId: string | null;
  channelId: string;
}): string | null {
  if (input.stoppedBecause === "empty-channel") {
    return null;
  }
  if (input.oldestObservedMessageId === null) {
    throw new Error(
      `cutoff-reached overlap for ${input.channelId} observed no messages`,
    );
  }
  return input.oldestObservedMessageId;
}
