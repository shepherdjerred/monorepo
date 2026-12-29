import { z } from "zod";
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

const inFlightVariantSearches = new WeakMap<
  VariantSuggestionCacheStore,
  Map<string, Promise<CatalogVariantSuggestionsResponse>>
>();

function inFlightMapFor(
  db: VariantSuggestionCacheStore,
): Map<string, Promise<CatalogVariantSuggestionsResponse>> {
  let map = inFlightVariantSearches.get(db);
  if (map === undefined) {
    map = new Map();
    inFlightVariantSearches.set(db, map);
  }
  return map;
}

type VariantSuggestionInput = {
  db: VariantSuggestionCacheStore;
  searchTrackers: TrackerVariantSearcher;
  kind: "movie" | "series";
  tmdbId: number;
  title: string;
  year: number | null;
  forceRefresh?: boolean;
  now?: () => Date;
};

async function scanAndCacheVariantSuggestions(
  input: VariantSuggestionInput,
  currentNow: Date,
  flights: Map<string, Promise<CatalogVariantSuggestionsResponse>>,
  key: string,
): Promise<CatalogVariantSuggestionsResponse> {
  await Promise.resolve();
  try {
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
    const expiresAt = new Date(
      currentNow.getTime() + VARIANT_SUGGESTION_TTL_MS,
    );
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
  } finally {
    flights.delete(key);
  }
}

export async function getCatalogVariantSuggestions(
  input: VariantSuggestionInput,
): Promise<CatalogVariantSuggestionsResponse> {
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
  const key = `${input.kind}:${String(input.tmdbId)}`;
  const flights = inFlightMapFor(input.db);
  const existing = flights.get(key);
  if (existing !== undefined) return existing;
  const pending = scanAndCacheVariantSuggestions(
    input,
    currentNow,
    flights,
    key,
  );
  flights.set(key, pending);
  return pending;
}

type TrackerProviderStore = {
  mediaProvider: {
    findMany: (args: {
      where: { enabled: true; id: { in: string[] } };
      orderBy: { id: "asc" };
    }) => PromiseLike<{ id: string }[]>;
  };
};

/** Searches all enabled trackers in parallel to gather variant title samples. */
export function createTrackerVariantSearcher(
  db: TrackerProviderStore,
  providers: Pick<ProviderRegistry, "withProvider">,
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
    const outcomes = await Promise.allSettled(
      enabled.map((provider) =>
        providers.withProvider(provider.id, (client) =>
          client.search({ query, kind: searchKind, page: 1 }),
        ),
      ),
    );
    const samples: TrackerReleaseSample[] = [];
    let succeeded = 0;
    let firstIntegrationError: IntegrationError | null = null;
    for (const outcome of outcomes) {
      if (outcome.status === "fulfilled") {
        succeeded += 1;
        for (const hit of outcome.value) {
          samples.push({ title: hit.title, providerId: hit.providerId });
        }
      } else {
        const error: unknown = outcome.reason;
        if (!(error instanceof IntegrationError)) throw error;
        firstIntegrationError ??= error;
      }
    }
    if (
      succeeded === 0 &&
      firstIntegrationError !== null &&
      enabled.length > 0
    ) {
      throw firstIntegrationError;
    }
    return samples;
  };
}
