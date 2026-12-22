import { z } from "zod";
import type { Database } from "#infrastructure/database.ts";
import { IntegrationError } from "#integrations/http.ts";
import {
  ProviderIdSchema,
  type ProviderRegistry,
} from "#automation/providers.ts";
import { sortProvidersByPriority } from "#domain/provider-tier.ts";
import {
  VariantSuggestionSchema,
  sanitizePlexEditionLabel,
  type CatalogVariantSuggestionsResponse,
  type VariantSuggestion,
} from "#shared/variants/contract.ts";
import { VARIANT_CUE_RULES } from "./cue-rules.ts";

export const VARIANT_SUGGESTION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export type TrackerReleaseSample = {
  title: string;
  providerId: string;
};

export type TrackerVariantSearchInput = {
  kind: "movie" | "series";
  tmdbId: number;
  title: string;
  year: number | null;
};

export type TrackerVariantSearcher = (
  input: TrackerVariantSearchInput,
) => Promise<readonly TrackerReleaseSample[]>;

const EXPLICIT_EDITION_TAG = /[{[]edition-([^}\]]+)[}\]]/giu;

function extractCuesFromTitle(title: string): string[] {
  const matched = new Set<string>();
  const suppressed = new Set<string>();
  for (const rule of VARIANT_CUE_RULES) {
    if (suppressed.has(rule.label)) continue;
    if (!rule.pattern.test(title)) continue;
    matched.add(rule.label);
    for (const label of rule.suppress ?? []) suppressed.add(label);
  }
  for (const match of title.matchAll(EXPLICIT_EDITION_TAG)) {
    const label = sanitizePlexEditionLabel(match[1]);
    if (label !== null && !hasCaseInsensitive(matched, label)) {
      matched.add(label);
    }
  }
  return [...matched];
}

function hasCaseInsensitive(values: ReadonlySet<string>, candidate: string) {
  const lower = candidate.toLowerCase();
  for (const value of values) {
    if (value.toLowerCase() === lower) return true;
  }
  return false;
}

/**
 * Pure domain extractor: clusters recurring distinct variant/edition cues
 * across tracker release titles with counts, tracker IDs, and sample titles.
 */
export function extractVariantSuggestionsFromReleases(
  releases: readonly TrackerReleaseSample[],
  options: { kind?: "movie" | "series" } = {},
): VariantSuggestion[] {
  const groups = new Map<
    string,
    {
      label: string;
      sampleTitle: string;
      releaseCount: number;
      trackers: Set<string>;
    }
  >();
  for (const release of releases) {
    for (const label of extractCuesFromTitle(release.title)) {
      const key = label.toLowerCase();
      const existing = groups.get(key);
      if (existing === undefined) {
        groups.set(key, {
          label,
          sampleTitle: release.title,
          releaseCount: 1,
          trackers: new Set([release.providerId]),
        });
      } else {
        existing.releaseCount += 1;
        existing.trackers.add(release.providerId);
      }
    }
  }
  const kind = options.kind ?? "movie";
  return [...groups.values()]
    .map((group) => ({
      label: group.label,
      sampleTitle: group.sampleTitle,
      releaseCount: group.releaseCount,
      trackers: [...group.trackers].sort(),
      plexEditionLabel:
        kind === "movie" ? sanitizePlexEditionLabel(group.label) : null,
    }))
    .sort(
      (left, right) =>
        right.releaseCount - left.releaseCount ||
        left.label.localeCompare(right.label),
    );
}

export type VariantSuggestionCacheStore = {
  catalogVariantSuggestion: {
    findUnique: (args: {
      where: { kind_tmdbId: { kind: string; tmdbId: number } };
    }) => PromiseLike<{
      suggestions: unknown;
      scannedAt: Date;
      expiresAt: Date;
    } | null>;
    upsert: (args: {
      where: { kind_tmdbId: { kind: string; tmdbId: number } };
      create: {
        kind: string;
        tmdbId: number;
        suggestions: VariantSuggestion[];
        scannedAt: Date;
        expiresAt: Date;
      };
      update: {
        suggestions: VariantSuggestion[];
        scannedAt: Date;
        expiresAt: Date;
      };
    }) => PromiseLike<unknown>;
  };
};

export async function getCatalogVariantSuggestions(input: {
  db: VariantSuggestionCacheStore;
  searchTrackers: TrackerVariantSearcher;
  kind: "movie" | "series";
  tmdbId: number;
  title: string;
  year: number | null;
  forceRefresh?: boolean;
  now?: () => Date;
}): Promise<CatalogVariantSuggestionsResponse> {
  const currentNow = (input.now ?? (() => new Date()))();
  if (input.forceRefresh !== true) {
    const cached = await input.db.catalogVariantSuggestion.findUnique({
      where: { kind_tmdbId: { kind: input.kind, tmdbId: input.tmdbId } },
    });
    if (cached !== null && cached.expiresAt.getTime() > currentNow.getTime()) {
      const parsed = z
        .array(VariantSuggestionSchema)
        .safeParse(cached.suggestions);
      if (parsed.success) {
        return {
          kind: input.kind,
          tmdbId: input.tmdbId,
          cached: true,
          scannedAt: cached.scannedAt.toISOString(),
          suggestions: parsed.data,
        };
      }
    }
  }
  let releases: readonly TrackerReleaseSample[];
  try {
    releases = await input.searchTrackers({
      kind: input.kind,
      tmdbId: input.tmdbId,
      title: input.title,
      year: input.year,
    });
  } catch {
    return {
      kind: input.kind,
      tmdbId: input.tmdbId,
      cached: false,
      scannedAt: currentNow.toISOString(),
      suggestions: [],
    };
  }
  const suggestions = extractVariantSuggestionsFromReleases(releases, {
    kind: input.kind,
  });
  const expiresAt = new Date(currentNow.getTime() + VARIANT_SUGGESTION_TTL_MS);
  await input.db.catalogVariantSuggestion.upsert({
    where: { kind_tmdbId: { kind: input.kind, tmdbId: input.tmdbId } },
    create: {
      kind: input.kind,
      tmdbId: input.tmdbId,
      suggestions,
      scannedAt: currentNow,
      expiresAt,
    },
    update: {
      suggestions,
      scannedAt: currentNow,
      expiresAt,
    },
  });
  return {
    kind: input.kind,
    tmdbId: input.tmdbId,
    cached: false,
    scannedAt: currentNow.toISOString(),
    suggestions,
  };
}

/** Searches all enabled trackers lazily to gather variant title samples. */
export function createTrackerVariantSearcher(
  db: Database,
  providers: ProviderRegistry,
): TrackerVariantSearcher {
  return async ({ kind, title, year }) => {
    const enabled = sortProvidersByPriority(
      await db.mediaProvider.findMany({
        where: { enabled: true, id: { in: ProviderIdSchema.options } },
        orderBy: { id: "asc" },
      }),
    );
    const query = year === null ? title : `${title} ${String(year)}`;
    const searchKind = kind === "movie" ? "movie" : "tv";
    const samples: TrackerReleaseSample[] = [];
    for (const provider of enabled) {
      try {
        const hits = await providers.withProvider(provider.id, (client) =>
          client.search({ query, kind: searchKind, page: 1 }),
        );
        for (const hit of hits) {
          samples.push({ title: hit.title, providerId: hit.providerId });
        }
      } catch (error) {
        if (!(error instanceof IntegrationError)) throw error;
      }
    }
    return samples;
  };
}
