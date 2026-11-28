import { z } from "zod";
import { MovieEditionScopeSchema } from "#shared/movie-editions/registry.ts";
import { MovieReleaseAssessmentRefSchema } from "#shared/movie-editions/release-assessment.ts";
import {
  providerSearchProgressSchema,
  RankedProviderCandidateSchema,
} from "#shared/acquisition/provider-search.ts";

/** Identifiers and explicit scope only; provider URLs, paths and credentials stay in Activities. */
export const MovieOperationV4Schema = z
  .strictObject({
    schemaVersion: z.literal(4),
    operationId: z.uuid(),
    mediaId: z.uuid(),
    generation: z.int().nonnegative(),
    scope: MovieEditionScopeSchema,
  })
  .refine(
    (input) => input.mediaId === input.scope.mediaId,
    "Movie Workflow target differs from its edition scope",
  );
/** Discovery bookkeeping only; this never supplies acquisition authority. */
export const MovieProviderSearchProgressV4Schema = providerSearchProgressSchema(
  RankedProviderCandidateSchema.extend({
    assessment: MovieReleaseAssessmentRefSchema,
  }),
);
export const MovieReconcileOperationV4Schema =
  MovieOperationV4Schema.safeExtend({
    providerSearchProgress: MovieProviderSearchProgressV4Schema.optional(),
  });
export const MovieAttemptOperationV4Schema = z.strictObject({
  schemaVersion: z.literal(4),
  operationId: z.uuid(),
  attemptId: z.uuid(),
  scope: MovieEditionScopeSchema,
});
export const MovieStagingInputV4Schema = MovieAttemptOperationV4Schema.extend({
  verifyUpgradeBeforeReplaceV1: z.literal(true).optional(),
});
export const MovieDecisionOperationV4Schema = z.strictObject({
  schemaVersion: z.literal(4),
  operationId: z.uuid(),
  decisionId: z.uuid(),
  scope: MovieEditionScopeSchema,
});
export type MovieOperationV4 = z.infer<typeof MovieOperationV4Schema>;
export type MovieProviderSearchProgressV4 = z.infer<
  typeof MovieProviderSearchProgressV4Schema
>;
export type MovieReconcileOperationV4 = z.infer<
  typeof MovieReconcileOperationV4Schema
>;
export type MovieAttemptOperationV4 = z.infer<
  typeof MovieAttemptOperationV4Schema
>;
export type MovieStagingInputV4 = z.infer<typeof MovieStagingInputV4Schema>;
export type MovieDecisionOperationV4 = z.infer<
  typeof MovieDecisionOperationV4Schema
>;
