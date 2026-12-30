import { z } from "zod";
import type { MediaActor } from "#application/auth.ts";
import { MediaError } from "#application/errors.ts";
import type { CatalogApplication } from "#application/ports.ts";
import { IntegrationError } from "#integrations/http.ts";
import type { TmdbClient, TmdbTitle } from "#integrations/tmdb.ts";
import type { Database } from "./database.ts";
import type { CatalogDetail, CatalogSearch } from "#shared/api.ts";
import {
  CATALOG_MAX_PAGE,
  CatalogFeedSchema,
  knownRuntimeMinutes,
  type CatalogFeed,
} from "#shared/catalog/contract.ts";
import { CatalogFeedCache } from "./catalog-feeds/cache.ts";
import {
  readCatalogLibraryState,
  type CatalogLibraryRead,
  type CatalogTitle,
} from "./library/views/catalog-state.ts";
import type { LibraryReadSettings } from "./library/views/plex-access.ts";
import { queueOperation, serializable } from "#automation/store.ts";
import {
  loadMovieCatalogIdentity,
  loadSeriesCatalogIdentity,
} from "./catalog-identity/catalog.ts";
import {
  catalogArtwork,
  persistCatalogMedia,
} from "./catalog-identity/persist.ts";
import { normalizeMovieReleases } from "#domain/calendar/release-dates.ts";
import { seriesLifecycleStatus } from "#domain/household/calendar.ts";
import type { ViewerWatch } from "#shared/watch-history/contract.ts";
import { readViewerWatchMap, viewerWatchKey } from "./watch-history/summary.ts";

function year(date: string | null): number | null {
  if (date === null || date.length === 0) return null;
  const result = Number(date.slice(0, 4));
  if (!Number.isInteger(result) || result < 1800 || result > 3000)
    throw new Error("Catalog returned an invalid release year");
  return result;
}

const PageSchema = z.int().min(1).max(CATALOG_MAX_PAGE);
const QuerySchema = z.string().trim().min(1).max(200);

export const CATALOG_DETAIL_TTL_MS = 4 * 60 * 60 * 1000;
export const CATALOG_DETAIL_NOT_FOUND_TTL_MS = 10 * 60 * 1000;
export const CATALOG_SEARCH_TTL_MS = 15 * 60 * 1000;
const CATALOG_DETAIL_MAX_ENTRIES = 1000;
const CATALOG_SEARCH_MAX_ENTRIES = 500;

function normalizeSearchQuery(query: string): string {
  return query.trim().toLowerCase().replaceAll(/\s+/gu, " ");
}

/** Bounded LRU + TTL cache with single-flight coalescing and optional 404 negative caching. */
class TtlLruCache<V> {
  private readonly entries = new Map<
    string,
    { value: V | null; expiresAt: number }
  >();
  private readonly inFlight = new Map<string, Promise<V | null>>();

  constructor(
    private readonly options: {
      maxEntries: number;
      ttlMs: number;
      negativeTtlMs?: number;
      now: () => number;
    },
  ) {}

  getOrLoad(key: string, load: () => Promise<V>): Promise<V | null> {
    const cached = this.entries.get(key);
    if (cached !== undefined) {
      if (this.options.now() < cached.expiresAt) {
        this.entries.delete(key);
        this.entries.set(key, cached);
        return Promise.resolve(cached.value);
      }
      this.entries.delete(key);
    }
    const existing = this.inFlight.get(key);
    if (existing !== undefined) return existing;
    const pending = this.run(key, load);
    this.inFlight.set(key, pending);
    return pending;
  }

  private set(key: string, value: V | null, expiresAt: number): void {
    this.entries.delete(key);
    this.entries.set(key, { value, expiresAt });
    while (this.entries.size > this.options.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  private async run(key: string, load: () => Promise<V>): Promise<V | null> {
    try {
      await Promise.resolve();
      const value = await load();
      this.set(key, value, this.options.now() + this.options.ttlMs);
      return value;
    } catch (error) {
      if (
        this.options.negativeTtlMs !== undefined &&
        error instanceof IntegrationError &&
        error.kind !== "authentication" &&
        error.status === 404
      ) {
        this.set(key, null, this.options.now() + this.options.negativeTtlMs);
        return null;
      }
      throw error;
    } finally {
      this.inFlight.delete(key);
    }
  }
}

function catalogItem(item: TmdbTitle) {
  const movie = item.media_type === "movie";
  return {
    externalId: item.id,
    kind: movie ? ("movie" as const) : ("series" as const),
    title: movie ? item.title : item.name,
    overview: item.overview,
    date: movie ? item.release_date : item.first_air_date,
    posterPath: item.poster_path,
    backdropPath: item.backdrop_path,
    originalLanguage: item.original_language,
  };
}

/**
 * TMDB being down, throttled or unreadable is an expected upstream failure:
 * the caller gets a typed 502 and the rest of its page keeps working. A
 * rejected credential is ours to fix and stays an internal error.
 */
async function fromTmdb<T>(
  read: () => Promise<T>,
  missing?: MediaError,
): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (!(error instanceof IntegrationError) || error.kind === "authentication")
      throw error;
    if (missing !== undefined && error.status === 404) throw missing;
    throw new MediaError(
      "catalog_unavailable",
      "The catalog is not answering right now. Try again in a moment.",
      502,
    );
  }
}

type CatalogLibraryReader = (
  actor: MediaActor,
  titles: readonly CatalogTitle[],
) => Promise<CatalogLibraryRead>;

type CatalogWatchReader = (
  actor: MediaActor,
  titles: readonly { kind: "movie" | "series"; externalId: number }[],
) => Promise<ReadonlyMap<string, ViewerWatch>>;

export class TmdbCatalogApplication implements CatalogApplication {
  private readonly feeds: CatalogFeedCache<
    Awaited<ReturnType<TmdbClient["list"]>>
  >;
  private readonly detailCache: TtlLruCache<
    Awaited<ReturnType<TmdbCatalogApplication["title"]>>
  >;
  private readonly searchCache: TtlLruCache<
    Awaited<ReturnType<TmdbClient["search"]>>
  >;
  private readonly library: CatalogLibraryReader;
  private readonly watched: CatalogWatchReader;

  /**
   * Without the Plex `settings` no reader's library access can be confirmed,
   * so every read reports `libraryAccess: "stale"`; adoption does not use them.
   */
  constructor(
    private readonly db: Database,
    private readonly tmdb: TmdbClient,
    settings: LibraryReadSettings = {},
    options: {
      now?: () => number;
      library?: CatalogLibraryReader;
      watched?: CatalogWatchReader;
    } = {},
  ) {
    const now = options.now ?? Date.now;
    this.feeds = new CatalogFeedCache(
      (feed, page) => tmdb.list(feed, page),
      now,
    );
    this.detailCache = new TtlLruCache({
      maxEntries: CATALOG_DETAIL_MAX_ENTRIES,
      ttlMs: CATALOG_DETAIL_TTL_MS,
      negativeTtlMs: CATALOG_DETAIL_NOT_FOUND_TTL_MS,
      now,
    });
    this.searchCache = new TtlLruCache({
      maxEntries: CATALOG_SEARCH_MAX_ENTRIES,
      ttlMs: CATALOG_SEARCH_TTL_MS,
      now,
    });
    this.library =
      options.library ??
      ((actor, titles) => readCatalogLibraryState(db, settings, actor, titles));
    this.watched =
      options.watched ??
      ((actor, titles) => readViewerWatchMap(db, actor.id, titles));
  }

  /** Pre-warms page 1 of all Discover feeds without throwing if TMDB is unreachable. */
  warmDiscoverFeeds(): Promise<void> {
    return this.feeds.warm(CatalogFeedSchema.options, 1);
  }

  async search(
    actor: MediaActor,
    query: string,
    page: number,
  ): Promise<CatalogSearch> {
    PageSchema.parse(page);
    const trimmed = QuerySchema.parse(query);
    const key = `${normalizeSearchQuery(trimmed)}\0${String(page)}`;
    const raw = await fromTmdb(() =>
      this.searchCache.getOrLoad(key, () => this.tmdb.search(trimmed, page)),
    );
    if (raw === null)
      throw new MediaError(
        "catalog_unavailable",
        "The catalog is not answering right now. Try again in a moment.",
        502,
      );
    return this.annotated(actor, raw);
  }

  async discover(
    actor: MediaActor,
    feed: CatalogFeed,
    page: number,
  ): Promise<CatalogSearch> {
    return this.annotated(
      actor,
      await fromTmdb(() => this.feeds.get(feed, page)),
    );
  }

  async details(
    actor: MediaActor,
    kind: "movie" | "series",
    externalId: number,
  ): Promise<CatalogDetail> {
    const missing = new MediaError(
      "catalog_title_not_found",
      "This title is not in the catalog",
      404,
    );
    const item = await fromTmdb(
      () =>
        this.detailCache.getOrLoad(`${kind}:${String(externalId)}`, () =>
          this.title(kind, externalId),
        ),
      missing,
    );
    if (item === null) throw missing;
    const [library, watched] = await Promise.all([
      this.library(actor, [item]),
      this.watched(actor, [{ kind, externalId }]),
    ]);
    return {
      ...item,
      library: library.state(item),
      libraryAccess: library.libraryAccess,
      viewerWatch: watched.get(viewerWatchKey(kind, externalId)) ?? null,
    };
  }

  /** The household's copy of each title is read after TMDB answered, never inside that wait. */
  private async annotated(
    actor: MediaActor,
    result: Awaited<ReturnType<TmdbClient["search"]>>,
  ): Promise<CatalogSearch> {
    const items = result.results.map((item) => catalogItem(item));
    const [library, watched] = await Promise.all([
      this.library(actor, items),
      this.watched(actor, items),
    ]);
    return {
      page: result.page,
      totalPages: Math.min(result.totalPages, CATALOG_MAX_PAGE),
      libraryAccess: library.libraryAccess,
      results: items.map((item) => ({
        ...item,
        library: library.state(item),
        viewerWatch:
          watched.get(viewerWatchKey(item.kind, item.externalId)) ?? null,
      })),
    };
  }

  private async title(kind: "movie" | "series", externalId: number) {
    if (kind === "movie") {
      const movie = await this.tmdb.movie(externalId);
      return {
        ...catalogItem({ ...movie, media_type: "movie" }),
        runtimeMinutes: knownRuntimeMinutes(movie.runtime),
        seasons: [],
      };
    }
    const item = await this.tmdb.series(externalId);
    return {
      ...catalogItem({ ...item, media_type: "tv" }),
      // TMDB gives a series no runtime of its own, so none is reported.
      runtimeMinutes: null,
      seasons: item.seasons.map((season) => ({
        externalId: season.id,
        seasonNumber: season.season_number,
        episodeCount: season.episode_count,
        title: season.name,
      })),
    };
  }

  async adopt(kind: "movie" | "series", externalId: number) {
    if (kind === "movie") {
      const { details: movie, identity } = await loadMovieCatalogIdentity(
        this.tmdb,
        externalId,
      );
      const originalYear = year(movie.release_date);
      const item = await serializable(this.db, (tx) =>
        persistCatalogMedia(tx, {
          kind,
          tmdbId: movie.id,
          title: movie.title,
          year: originalYear,
          runtimeMinutes: movie.runtime,
          originalLanguage: movie.original_language,
          identity,
          artwork: catalogArtwork(movie),
          releaseDates: normalizeMovieReleases(
            movie.release_dates?.results ?? [],
            { originalYear, today: new Date().toISOString().slice(0, 10) },
          ),
        }),
      );
      return { mediaId: item.id };
    }
    const {
      details: series,
      identity,
      titleDistinct,
    } = await loadSeriesCatalogIdentity(this.tmdb, externalId);
    return serializable(this.db, async (db) => {
      const item = await persistCatalogMedia(db, {
        kind,
        tmdbId: series.id,
        title: series.name,
        year: year(series.first_air_date),
        originalLanguage: series.original_language,
        runtimeMinutes: null,
        identity,
        titleDistinct,
        artwork: catalogArtwork(series),
        seriesStatus: seriesLifecycleStatus(series.status),
      });
      await queueOperation(db, {
        key: `catalog:${item.id}:${String(Math.floor(Date.now() / 3_600_000))}`,
        kind: "refresh_catalog",
        targetId: item.id,
        payload: { mediaId: item.id, cursor: null },
      });
      return { mediaId: item.id };
    });
  }
}
