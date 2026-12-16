import { z } from "zod";
import {
  PlexMovieAssociationV2Schema,
  PlexBindingSnapshotSchema,
  type PlexBindingFreshness,
} from "#shared/plex-binding/contract.ts";
import { PlexVerificationFactsSchema } from "#shared/plex-binding/observations.ts";
import {
  PlexBindingExpectedSchema,
  expectedCoverageMatches,
} from "#shared/plex-binding/expected.ts";
import {
  PlexAttemptBaseFields,
  plexCommandSchema,
} from "#shared/plex-binding/publication.ts";
import { MovieAttemptOperationV4Schema } from "./lifecycle/automation-v4.ts";
import { MovieEditionHashSchema as Hash } from "./registry.ts";

export const MovieServingPlexV2Schema = z.strictObject({
  schemaVersion: z.literal(2),
  purpose: z.literal("current_serving"),
  associations: z.tuple([PlexMovieAssociationV2Schema]),
  verification: PlexVerificationFactsSchema,
});
export type VerifiedMovieServingPlexV2 = z.infer<
  typeof MovieServingPlexV2Schema
> & { freshness: PlexBindingFreshness };

export function createSingleMoviePlexExpectedSchema<
  Version extends number,
  OriginalItem extends z.ZodType,
  ParentKind extends string,
  Reference extends z.ZodType,
>(options: {
  schemaVersion: Version;
  originalItem: OriginalItem;
  parentKind: ParentKind;
  reference: Reference;
  coverageMessage: string;
  retainedGroupMessage: string;
}) {
  return z
    .strictObject({
      ...PlexBindingExpectedSchema.shape,
      schemaVersion: z.literal(options.schemaVersion),
      originalItem: options.originalItem,
      targets: z.tuple([PlexBindingExpectedSchema.shape.targets.element]),
      previous: z.tuple([PlexBindingExpectedSchema.shape.previous.element]),
      oldGroups: PlexBindingExpectedSchema.shape.oldGroups.max(1),
      newGroups: z.tuple([PlexBindingExpectedSchema.shape.newGroups.element]),
      parents: z.tuple([
        z.strictObject({
          kind: z.literal(options.parentKind),
          recoveryEpoch: z.int().nonnegative(),
          reference: options.reference,
        }),
      ]),
    })
    .refine(expectedCoverageMatches, options.coverageMessage)
    .refine(
      (value) =>
        value.oldGroups.length === 0 ||
        JSON.stringify(value.oldGroups[0]) ===
          JSON.stringify(value.newGroups[0]),
      options.retainedGroupMessage,
    );
}

export const MovieServingPlexReboundFields = {
  observation: MovieServingPlexV2Schema,
  binding: PlexBindingSnapshotSchema,
  sdk: z.strictObject({
    observedAt: z.iso.datetime(),
    expiresAt: z.iso.datetime(),
  }),
  writerExpiresAt: z.iso.datetime(),
  assetPlexPublishedAt: z.iso.datetime().nullable(),
  reboundAt: z.iso.datetime(),
  committedAt: z.iso.datetime(),
};

/** A separate immutable completion; historical acquisitionPlexReceipt remains literal. */
export const MoviePlexReceiptV2Schema = z.strictObject({
  schemaVersion: z.literal(2),
  input: MovieAttemptOperationV4Schema,
  command: plexCommandSchema(
    z.enum(["reconcile_movie_edition_v4", "acquire_movie_edition_v4"]),
  ),
  attempt: z.strictObject({
    ...PlexAttemptBaseFields,
    recoveryEpoch: z.int().nonnegative(),
    identityHash: Hash,
    birthHash: Hash,
    generationsHash: Hash,
    filePlanHash: Hash,
  }),
  publication: z.strictObject({
    transitionId: z.uuid(),
    intentHash: Hash,
    outcomeHash: Hash,
  }),
  expected: PlexBindingExpectedSchema,
  observation: MovieServingPlexV2Schema,
  binding: PlexBindingSnapshotSchema,
  publishedAt: z.iso.datetime(),
  committedAt: z.iso.datetime(),
});
