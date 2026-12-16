import { z } from "zod";
import { MovieOperationV4Schema } from "./lifecycle/automation-v4.ts";
import { MovieRestoreReferenceV1Schema } from "./publication-v2.ts";
import {
  MovieServingPlexReboundFields,
  createSingleMoviePlexExpectedSchema,
} from "./plex-v2.ts";
import { MovieEditionHashSchema as Hash } from "./registry.ts";
import {
  PlexBindingSnapshotSchema,
  PlexPartIdentitySchema,
} from "#shared/plex-binding/contract.ts";
import { PlexDecimalIdSchema } from "#shared/plex-events/contract.ts";

/** Restore is a distinct parent protocol; ordinary restore/acquisition expected bodies remain literal. */
export const MovieRestorePlexExpectedV1Schema =
  createSingleMoviePlexExpectedSchema({
    schemaVersion: 3,
    originalItem: z.strictObject({
      binding: PlexBindingSnapshotSchema,
      ratingKey: PlexDecimalIdSchema,
      part: PlexPartIdentitySchema.pick({ id: true, file: true }),
    }),
    parentKind: "movie_restore_publication_v1",
    reference: MovieRestoreReferenceV1Schema,
    coverageMessage:
      "Movie restore Plex binding needs its exact physical scope",
    retainedGroupMessage:
      "Restored serving may retain only its same exact physical group",
  });

export const MovieRestorePlexReceiptV1Schema = z.strictObject({
  schemaVersion: z.literal(1),
  input: MovieOperationV4Schema,
  command: z.strictObject({
    kind: z.literal("restore_movie_edition_v4"),
    targetId: z.uuid(),
    userId: z.uuid().nullable(),
    payloadHash: Hash,
  }),
  publication: MovieRestoreReferenceV1Schema,
  expected: MovieRestorePlexExpectedV1Schema,
  ...MovieServingPlexReboundFields,
});
export const MovieRestorePlexReceiptEnvelopeV1Schema = z.strictObject({
  receipt: MovieRestorePlexReceiptV1Schema,
  receiptHash: Hash,
});
export type MovieRestorePlexExpectedV1 = z.infer<
  typeof MovieRestorePlexExpectedV1Schema
>;
export type MovieRestorePlexReceiptV1 = z.infer<
  typeof MovieRestorePlexReceiptV1Schema
>;
