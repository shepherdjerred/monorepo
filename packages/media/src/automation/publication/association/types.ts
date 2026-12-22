import { z } from "zod";
import type { PlexClient } from "#integrations/plex.ts";
import {
  PlexDecimalIdSchema,
  type PlexAccess,
} from "#shared/plex-events/contract.ts";
import type { PlexBindingReason } from "#infrastructure/plex-binding/errors.ts";
import {
  CatalogReferenceSchema,
  type CatalogReference,
} from "#shared/acquisition/catalog.ts";

export type AssociationExecution = {
  readonly signal: AbortSignal;
  checkpoint: () => Promise<void>;
};

export type AssociationContext = {
  plex: PlexClient;
  execution: AssociationExecution;
};

export type VideoSection = {
  sectionId: string;
  sectionType: "movie" | "show";
};

export const PlexBindingScopeSchema = z.strictObject({
  mediaId: z.uuid(),
  edition: z.literal("default"),
});
export type PlexBindingScope = z.infer<typeof PlexBindingScopeSchema>;

export function plexScopeKey(scope: {
  mediaId: string;
  edition: string;
}): string {
  return `${scope.mediaId}/${scope.edition}`;
}

export const PlexPartIdentitySchema = z.strictObject({
  id: PlexDecimalIdSchema,
  file: z.string().min(1).max(4096),
  sizeBytes: z.string().regex(/^\d+$/u).optional(),
});

const Guids = z.array(z.string().min(1).max(2048)).max(100);

export const PlexEpisodeHierarchySchema = z.strictObject({
  episode: z.strictObject({
    ratingKey: PlexDecimalIdSchema,
    parentRatingKey: PlexDecimalIdSchema,
    grandparentRatingKey: PlexDecimalIdSchema,
    index: z.int().nonnegative(),
    parentIndex: z.int().nonnegative(),
  }),
  season: z.strictObject({
    ratingKey: PlexDecimalIdSchema,
    type: z.literal("season"),
    index: z.int().nonnegative(),
    parentRatingKey: PlexDecimalIdSchema,
    sectionId: PlexDecimalIdSchema.optional(),
  }),
  show: z.strictObject({
    ratingKey: PlexDecimalIdSchema,
    type: z.literal("show"),
    guids: Guids,
    sectionId: PlexDecimalIdSchema.optional(),
  }),
});

export type PlexCanonicalTarget =
  | {
      kind: "movie";
      scope: PlexBindingScope;
      canonicalRootId: string;
      references: CatalogReference[];
    }
  | {
      kind: "episode";
      scope: PlexBindingScope;
      canonicalRootId: string;
      references: CatalogReference[];
      coordinate: {
        mediaId: string;
        seriesId: string;
        seasonNumber: number;
        episodeNumber: number;
      };
    };

export type PlexVerificationProtected = {
  status: "protected";
  reason: PlexBindingReason;
};

export type ServingScopeAccess = {
  serverMachineId: string;
  access: readonly PlexAccess[];
};

export function matchesCanonicalReferences(
  guids: readonly string[],
  references: readonly CatalogReference[],
): boolean {
  if (references.length === 0) return false;
  const observed = new Map<string, string>();
  for (const guid of guids) {
    const match = /^(tmdb|imdb|tvdb):\/\/(.*)$/u.exec(guid);
    if (match === null) continue;
    const parsed = CatalogReferenceSchema.safeParse({
      kind: "movie",
      namespace: match[1],
      value: match[2],
    });
    if (parsed.success) observed.set(parsed.data.namespace, parsed.data.value);
  }
  let matched = false;
  for (const reference of references) {
    const value = observed.get(reference.namespace);
    if (value === undefined) continue;
    if (value !== reference.value) return false;
    matched = true;
  }
  return matched;
}
