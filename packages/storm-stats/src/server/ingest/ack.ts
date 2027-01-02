import { z } from "zod";
import { NonNegIntSchema } from "@shepherdjerred/storm-stats/shared/contract.ts";

/** What storm-stats answers when it stored a batch. */
export const IngestBatchAckSchema = z.strictObject({
  acceptedEvents: NonNegIntSchema,
  duplicateEvents: NonNegIntSchema,
  updatedPlayers: NonNegIntSchema,
  // Snapshot sections left out of the batch because they were invalid.
  refusedSections: z.array(
    z.strictObject({ section: z.string(), reason: z.string() }),
  ),
});
export type IngestBatchAck = z.infer<typeof IngestBatchAckSchema>;
export type StoredIngestBatch = Omit<IngestBatchAck, "refusedSections">;
