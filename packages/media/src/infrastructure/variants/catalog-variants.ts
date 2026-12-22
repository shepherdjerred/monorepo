import type { MediaActor } from "#application/auth.ts";
import { requireOwner } from "#application/errors.ts";
import type { CatalogApplication } from "#application/ports.ts";
import type { Database } from "#infrastructure/database.ts";
import {
  createTrackerVariantSearcher,
  getCatalogVariantSuggestions,
  type TrackerVariantSearcher,
} from "#automation/variants/suggestions.ts";
import type { ProviderRegistry } from "#automation/providers.ts";
import type { CatalogVariantSuggestionsResponse } from "#shared/variants/contract.ts";

export type CatalogVariantSuggestionsInput = {
  actor: MediaActor;
  kind: "movie" | "series";
  tmdbId: number;
  title?: string | undefined;
  year?: number | null | undefined;
  forceRefresh?: boolean | undefined;
};

export type CatalogVariantSuggestionsService = {
  suggest: (
    input: CatalogVariantSuggestionsInput,
  ) => Promise<CatalogVariantSuggestionsResponse>;
};

async function resolveTitleAndYear(
  db: Database,
  catalog: Pick<CatalogApplication, "details">,
  input: CatalogVariantSuggestionsInput,
): Promise<{ title: string; year: number | null }> {
  if (input.title !== undefined && input.title.trim().length > 0) {
    return { title: input.title.trim(), year: input.year ?? null };
  }
  const existing = await db.mediaItem.findUnique({
    where: { kind_tmdbId: { kind: input.kind, tmdbId: input.tmdbId } },
    select: { title: true, year: true },
  });
  if (existing !== null) {
    return { title: existing.title, year: existing.year };
  }
  const details = await catalog.details(input.actor, input.kind, input.tmdbId);
  const parsedYear = Number(details.date.slice(0, 4));
  return {
    title: details.title,
    year:
      Number.isInteger(parsedYear) && parsedYear >= 1800 && parsedYear <= 3000
        ? parsedYear
        : null,
  };
}

export function createCatalogVariantSuggestionsService(input: {
  db: Database;
  catalog: Pick<CatalogApplication, "details">;
  providers?: ProviderRegistry;
  searchTrackers?: TrackerVariantSearcher;
  now?: () => Date;
}): CatalogVariantSuggestionsService {
  const searchTrackers =
    input.searchTrackers ??
    (input.providers === undefined
      ? () => Promise.resolve([])
      : createTrackerVariantSearcher(input.db, input.providers));
  return {
    async suggest(request) {
      if (request.forceRefresh === true) requireOwner(request.actor);
      const resolved = await resolveTitleAndYear(
        input.db,
        input.catalog,
        request,
      );
      return getCatalogVariantSuggestions({
        db: input.db,
        searchTrackers,
        kind: request.kind,
        tmdbId: request.tmdbId,
        title: resolved.title,
        year: resolved.year,
        forceRefresh: request.forceRefresh === true,
        ...(input.now === undefined ? {} : { now: input.now }),
      });
    },
  };
}
