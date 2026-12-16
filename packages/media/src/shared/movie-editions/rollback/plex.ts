import { z } from "zod";
import {
  MovieServingPlexReboundFields,
  createSingleMoviePlexExpectedSchema,
} from "#shared/movie-editions/plex-v2.ts";
import { MovieEditionHashSchema as Hash } from "#shared/movie-editions/registry.ts";
import { MovieRollbackReferenceV1Schema } from "./reference.ts";
import { MovieRollbackInvocationV1Schema } from "./operation.ts";
import { MovieRollbackOriginalItemV1Schema } from "./physical.ts";

export const MovieRollbackPlexExpectedV1Schema =
  createSingleMoviePlexExpectedSchema({
    schemaVersion: 4,
    originalItem: MovieRollbackOriginalItemV1Schema,
    parentKind: "movie_rollback_publication_v1",
    reference: MovieRollbackReferenceV1Schema,
    coverageMessage: "Movie rollback serving needs its exact restored group",
    retainedGroupMessage:
      "Movie rollback serving may retain only its exact restored group",
  });
export const MovieRollbackPlexV1Schema = z.strictObject({
  schemaVersion: z.literal(1),
  transactionId: z.string().regex(/^[1-9]\d*$/u),
  operationId: z.uuid(),
  invocation: MovieRollbackInvocationV1Schema,
  intentId: z.uuid(),
  intentHash: Hash,
  physicalHash: Hash,
  publication: MovieRollbackReferenceV1Schema,
  expected: MovieRollbackPlexExpectedV1Schema,
  ...MovieServingPlexReboundFields,
});
export const MovieRollbackPlexEnvelopeV1Schema = z.strictObject({
  receipt: MovieRollbackPlexV1Schema,
  receiptHash: Hash,
  raw: z.string().min(1),
});
export type MovieRollbackPlexExpectedV1 = z.infer<
  typeof MovieRollbackPlexExpectedV1Schema
>;
export type MovieRollbackPlexV1 = z.infer<typeof MovieRollbackPlexV1Schema>;
