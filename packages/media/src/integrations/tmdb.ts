import { z } from "zod";
import {
  endpoint,
  IntegrationError,
  request,
  type FetchTransport,
} from "./http.ts";
import { boundedBytes } from "./providers.ts";
import {
  GroupIdSchema,
  MovieTitlesSchema,
  SeriesTitlesSchema,
  SeriesNamesSchema,
  EpisodeGroupsSchema,
  EpisodeGroupSchema,
  normalizeEpisodeGroup,
} from "./tmdb/catalog.ts";
import type { CatalogFeed } from "#shared/catalog/contract.ts";

const MovieSchema = z.object({
  id: z.number().int().positive(),
  title: z.string(),
  original_title: z.string(),
  overview: z.string(),
  release_date: z.union([z.literal(""), z.iso.date()]),
  poster_path: z.string().nullable(),
  backdrop_path: z.string().nullable(),
  original_language: z.string(),
});
const SeriesSchema = z.object({
  id: z.number().int().positive(),
  name: z.string(),
  original_name: z.string(),
  overview: z.string(),
  first_air_date: z.union([z.literal(""), z.iso.date()]),
  poster_path: z.string().nullable(),
  backdrop_path: z.string().nullable(),
  original_language: z.string(),
  origin_country: z.array(z.string()).optional(),
});
const paging = {
  page: z.number().int().positive(),
  total_pages: z.number().int().nonnegative(),
};
const SearchSchema = z.object({
  ...paging,
  results: z.array(
    z.discriminatedUnion("media_type", [
      MovieSchema.extend({ media_type: z.literal("movie") }),
      SeriesSchema.extend({ media_type: z.literal("tv") }),
      z.object({
        media_type: z.literal("person"),
        id: z.number().int(),
        name: z.string(),
      }),
    ]),
  ),
});
const MovieListSchema = z.object({ ...paging, results: z.array(MovieSchema) });
const SeriesListSchema = z.object({
  ...paging,
  results: z.array(SeriesSchema),
});
/** A movie or series as TMDB lists it, labelled the way `search/multi` labels it. */
export type TmdbTitle =
  | (z.infer<typeof MovieSchema> & { media_type: "movie" })
  | (z.infer<typeof SeriesSchema> & { media_type: "tv" });
type TmdbTitlePage = { page: number; totalPages: number; results: TmdbTitle[] };

function mixedTitles(result: z.infer<typeof SearchSchema>): TmdbTitlePage {
  return {
    page: result.page,
    totalPages: result.total_pages,
    results: result.results.filter((item) => item.media_type !== "person"),
  };
}

function movieTitles(result: z.infer<typeof MovieListSchema>): TmdbTitlePage {
  return {
    page: result.page,
    totalPages: result.total_pages,
    results: result.results.map((item) => ({ ...item, media_type: "movie" })),
  };
}

function seriesTitles(result: z.infer<typeof SeriesListSchema>): TmdbTitlePage {
  return {
    page: result.page,
    totalPages: result.total_pages,
    results: result.results.map((item) => ({ ...item, media_type: "tv" })),
  };
}
/**
 * TMDB list endpoints behind each discover feed. Only `trending/all` mixes
 * movies, series and people and labels each result with `media_type`; the
 * others return one kind and no label.
 */
const feeds = {
  trending: { path: "trending/all/week", params: {}, media: "mixed" },
  popular_movies: { path: "movie/popular", params: {}, media: "movie" },
  popular_series: { path: "tv/popular", params: {}, media: "tv" },
  upcoming_movies: {
    path: "movie/upcoming",
    params: { region: "US" },
    media: "movie",
  },
  on_the_air: { path: "tv/on_the_air", params: {}, media: "tv" },
} as const satisfies Record<
  CatalogFeed,
  {
    path: string;
    params: Record<string, string>;
    media: "mixed" | "movie" | "tv";
  }
>;
const EpisodeSchema = z.object({
  id: z.number().int().positive(),
  name: z.string(),
  overview: z.string(),
  season_number: z.number().int().nonnegative(),
  episode_number: z.number().int().nonnegative(),
  air_date: z.union([z.literal(""), z.iso.date()]).nullable(),
  runtime: z.number().int().positive().nullable().optional(),
});

export type TmdbCredential =
  | { kind: "bearer"; token: string }
  | { kind: "api-key"; apiKey: string };

/**
 * TMDB's JSON is an external boundary. A body Media cannot read is an upstream
 * failure like any other, so callers see one error type for all of them.
 */
function readWire<T>(schema: z.ZodType<T>, wire: unknown): T {
  const result = schema.safeParse(wire);
  if (result.success) return result.data;
  const failure = new IntegrationError("tmdb", "invalid-response");
  failure.cause = result.error;
  throw failure;
}

export class TmdbClient {
  constructor(
    private readonly credential: TmdbCredential,
    private readonly transport: FetchTransport = fetch,
  ) {}

  async search(query: string, page = 1, signal?: AbortSignal) {
    z.string().trim().min(1).max(200).parse(query);
    z.number().int().min(1).max(500).parse(page);
    return mixedTitles(
      readWire(
        SearchSchema,
        await this.get(
          "search/multi",
          { query, page: String(page), include_adult: "false" },
          signal,
        ),
      ),
    );
  }

  /** The best-matching series for a name, with how many people rated each. */
  async searchSeries(query: string, signal?: AbortSignal) {
    z.string().trim().min(1).max(200).parse(query);
    const found = readWire(
      SeriesNamesSchema,
      await this.get("search/tv", { query, include_adult: "false" }, signal),
    );
    return found.results;
  }

  /** One page of a discover feed, in the shape `search` returns. */
  async list(feed: CatalogFeed, page = 1, signal?: AbortSignal) {
    z.number().int().min(1).max(500).parse(page);
    const source = feeds[feed];
    const wire = await this.get(
      source.path,
      { ...source.params, page: String(page) },
      signal,
    );
    const result =
      source.media === "mixed"
        ? mixedTitles(readWire(SearchSchema, wire))
        : source.media === "movie"
          ? movieTitles(readWire(MovieListSchema, wire))
          : seriesTitles(readWire(SeriesListSchema, wire));
    // A list that ignored `page` would otherwise repeat its first page forever.
    if (result.page !== page)
      throw new IntegrationError("tmdb", "invalid-response");
    return result;
  }

  /** Chart reads need only stable IDs, including for titles with incomplete metadata. */
  async chartPage(
    path:
      | `${"movie" | "tv"}/${"popular" | "top_rated"}`
      | `trending/${"movie" | "tv"}/week`
      | "tv/on_the_air"
      | "tv/airing_today",
    page: number,
    signal: AbortSignal,
  ) {
    return readWire(
      z.object({
        ...paging,
        total_results: z.int().positive(),
        results: z
          .array(z.object({ id: z.int().positive() }))
          .min(1)
          .max(20),
      }),
      await this.get(path, { page: String(page), language: "en-US" }, signal),
    );
  }

  async movie(id: number, signal?: AbortSignal) {
    z.number().int().positive().parse(id);
    return readWire(
      MovieSchema.extend({
        imdb_id: z.string().nullable(),
        runtime: z.number().nullable(),
        release_dates: z
          .object({
            results: z
              .array(
                z.object({
                  iso_3166_1: z.string().length(2),
                  release_dates: z
                    .array(
                      z.object({
                        type: z.int().min(1).max(6),
                        release_date: z.string(),
                      }),
                    )
                    .max(500),
                }),
              )
              .max(300),
          })
          .optional(),
      }),
      await this.get(
        `movie/${String(id)}`,
        { append_to_response: "release_dates" },
        signal,
      ),
    );
  }

  async series(id: number, signal?: AbortSignal) {
    z.number().int().positive().parse(id);
    return readWire(
      SeriesSchema.extend({
        status: z.string().max(100).optional(),
        seasons: z.array(
          z.object({
            id: z.number().int(),
            season_number: z.number().int(),
            episode_count: z.number().int(),
            name: z.string(),
          }),
        ),
      }),
      await this.get(`tv/${String(id)}`, {}, signal),
    );
  }

  async season(seriesId: number, season: number, signal?: AbortSignal) {
    z.number().int().positive().parse(seriesId);
    z.number().int().nonnegative().parse(season);
    return z
      .object({ episodes: z.array(EpisodeSchema) })
      .parse(
        await this.get(
          `tv/${String(seriesId)}/season/${String(season)}`,
          {},
          signal,
        ),
      ).episodes;
  }

  async findExternal(
    source: "tvdb_id" | "imdb_id",
    id: string,
    signal?: AbortSignal,
  ) {
    (source === "tvdb_id"
      ? z.string().regex(/^[1-9]\d{0,10}$/u)
      : z.string().regex(/^tt\d{1,12}$/u)
    ).parse(id);
    const result = z.object({
      movie_results: z
        .array(z.object({ id: z.number().int().positive() }))
        .max(100),
      tv_results: z
        .array(z.object({ id: z.number().int().positive() }))
        .max(100),
    });
    return result.parse(
      await this.get(`find/${id}`, { external_source: source }, signal),
    );
  }

  async seriesExternalIds(id: number, signal?: AbortSignal) {
    z.number().int().positive().parse(id);
    return z
      .object({
        id: z.number().int().positive(),
        tvdb_id: z.number().int().positive().nullable(),
        imdb_id: z
          .string()
          .regex(/^tt\d+$/u)
          .nullable(),
      })
      .parse(await this.get(`tv/${String(id)}/external_ids`, {}, signal));
  }

  async alternativeTitles(
    kind: "movie" | "series",
    id: number,
    signal?: AbortSignal,
  ) {
    z.int().positive().parse(id);
    const wire = await this.get(
      `${kind === "movie" ? "movie" : "tv"}/${String(id)}/alternative_titles`,
      {},
      signal,
    );
    const result =
      kind === "movie"
        ? MovieTitlesSchema.parse(wire)
        : SeriesTitlesSchema.parse(wire);
    if (result.id !== id)
      throw new IntegrationError("tmdb", "invalid-response");
    const titles = "titles" in result ? result.titles : result.results;
    return {
      id,
      titles: titles.map((title) => ({
        title: title.title,
        country: title.iso_3166_1,
        type: title.type,
      })),
    };
  }

  async episodeGroups(seriesId: number, signal?: AbortSignal) {
    z.int().positive().parse(seriesId);
    const result = EpisodeGroupsSchema.parse(
      await this.get(`tv/${String(seriesId)}/episode_groups`, {}, signal),
    );
    if (result.id !== seriesId)
      throw new IntegrationError("tmdb", "invalid-response");
    return {
      seriesId,
      groups: result.results.map((group) => ({
        id: group.id,
        name: group.name,
        type: group.type,
        episodeCount: group.episode_count,
        groupCount: group.group_count,
      })),
    };
  }

  async episodeGroup(groupId: string, signal?: AbortSignal) {
    GroupIdSchema.parse(groupId);
    const result = EpisodeGroupSchema.parse(
      await this.get(`tv/episode_group/${groupId}`, {}, signal),
    );
    if (result.id !== groupId)
      throw new IntegrationError("tmdb", "invalid-response");
    return normalizeEpisodeGroup(result);
  }

  private async get(
    path: string,
    params: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const url = endpoint("https://api.themoviedb.org/3", path);
    url.search = new URLSearchParams(params).toString();
    const headers: Record<string, string> = { Accept: "application/json" };
    if (this.credential.kind === "api-key")
      url.searchParams.set("api_key", this.credential.apiKey);
    else headers["Authorization"] = `Bearer ${this.credential.token}`;
    const response = await request(this.transport, "tmdb", url, {
      headers,
      ...(signal === undefined ? {} : { signal }),
    });
    const bytes = await this.body(response);
    try {
      return JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      );
    } catch {
      throw new IntegrationError("tmdb", "invalid-response");
    }
  }

  /**
   * A connection that fails or times out after the headers arrived rejects the
   * body read with the stream's own error. That is TMDB being unavailable, the
   * same as a connection that never answered.
   */
  private async body(response: Response): Promise<Uint8Array<ArrayBuffer>> {
    try {
      return await boundedBytes(response, 8 * 1024 * 1024, "tmdb");
    } catch (error) {
      if (error instanceof IntegrationError) throw error;
      throw new IntegrationError("tmdb", "unavailable");
    }
  }
}
