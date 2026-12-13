import { z } from "zod";

export const MovieImportProgressSchema = z.discriminatedUnion("state", [
  z.strictObject({ state: z.literal("checking") }),
  z.strictObject({ state: z.literal("importing") }),
  z.strictObject({
    state: z.literal("blocked"),
    reason: z.enum([
      "staging_conflict",
      "catalog_verification",
      "plex_verification",
      "processing_window_expired",
      "request_verification",
      "other",
    ]),
  }),
]);

export type MovieImportProgress = z.infer<typeof MovieImportProgressSchema>;
