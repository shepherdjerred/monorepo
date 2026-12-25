import { z } from "zod";
import type { LegacyTitle } from "#domain/legacy-handover/step.ts";
import {
  endpoint,
  IntegrationError,
  json,
  request,
  type FetchTransport,
} from "#integrations/http.ts";

const Id = z.int().positive();
const SeriesSchema = z.object({
  id: Id,
  title: z.string(),
  tmdbId: z.int().nonnegative(),
  monitored: z.boolean(),
  ended: z.boolean(),
  statistics: z.object({ episodeFileCount: z.int().nonnegative() }),
});
const MovieSchema = z.object({
  id: Id,
  title: z.string(),
  tmdbId: z.int().nonnegative(),
  monitored: z.boolean(),
  movieFile: z.object({ path: z.string() }).optional(),
});
const EpisodeSchema = z.object({
  seriesId: Id,
  seasonNumber: z.int().nonnegative(),
  episodeNumber: z.int().nonnegative(),
});
const PAGE_SIZE = 1000;
function pageOf<T extends z.ZodType>(record: T) {
  return z.object({
    totalRecords: z.int().nonnegative().max(PAGE_SIZE),
    records: z.array(record),
  });
}

type Config = { baseUrl: string; apiKey: string };

/** The two calls Sonarr and Radarr share. Neither client can delete anything. */
class LegacyArrClient {
  constructor(
    readonly name: "sonarr" | "radarr",
    private readonly config: Config,
    private readonly transport: FetchTransport,
  ) {}

  protected async read<T extends z.ZodType>(
    schema: T,
    path: string,
    query: Record<string, string> = {},
  ): Promise<z.output<T>> {
    const url = endpoint(this.config.baseUrl, `api/v3/${path}`);
    url.search = new URLSearchParams(query).toString();
    const response = await request(this.transport, this.name, url, {
      headers: this.headers(),
    });
    const parsed = schema.safeParse(await json(response, this.name));
    if (!parsed.success)
      throw new IntegrationError(this.name, "invalid-response");
    return parsed.data;
  }

  /** Writes the app's own record back with only the monitoring changed. */
  protected async stopMonitoring(
    path: string,
    change: (record: Record<string, unknown>) => Record<string, unknown>,
  ) {
    const Monitored = z.looseObject({ monitored: z.boolean() });
    const current = await this.read(Monitored, path);
    await request(
      this.transport,
      this.name,
      endpoint(this.config.baseUrl, `api/v3/${path}`),
      {
        method: "PUT",
        mutation: true,
        headers: { ...this.headers(), "Content-Type": "application/json" },
        body: JSON.stringify({ ...change(current), monitored: false }),
      },
    );
    const after = await this.read(Monitored, path);
    if (after.monitored) throw new IntegrationError(this.name, "conflict");
  }

  private headers() {
    return { Accept: "application/json", "X-Api-Key": this.config.apiKey };
  }
}

export class SonarrClient extends LegacyArrClient {
  constructor(config: Config, transport: FetchTransport = fetch) {
    super("sonarr", config, transport);
  }

  async titles(): Promise<LegacyTitle[]> {
    const pageSize = String(PAGE_SIZE);
    const [series, queue, missing] = await Promise.all([
      this.read(z.array(SeriesSchema), "series"),
      this.read(pageOf(z.object({ seriesId: Id })), "queue", { pageSize }),
      this.read(pageOf(EpisodeSchema), "wanted/missing", {
        pageSize,
        monitored: "true",
      }),
    ]);
    const queued = new Set(queue.records.map((item) => item.seriesId));
    return series
      .filter((item) => item.tmdbId > 0)
      .map((item) => ({
        id: `sonarr:${String(item.id)}`,
        kind: "series",
        tmdbId: item.tmdbId,
        title: item.title,
        monitored: item.monitored,
        continuing: !item.ended,
        queued: queued.has(item.id),
        fileCount: item.statistics.episodeFileCount,
        missing: missing.records
          .filter((episode) => episode.seriesId === item.id)
          .map((episode) => ({
            season: episode.seasonNumber,
            episode: episode.episodeNumber,
          })),
      }));
  }

  async files(id: number): Promise<string[]> {
    const files = await this.read(
      z.array(z.object({ path: z.string() })),
      "episodefile",
      { seriesId: String(id) },
    );
    return files.map((file) => file.path);
  }

  /** Seasons too, so asking for one season later monitors only that one. */
  async release(id: number) {
    const Seasons = z.array(z.looseObject({ seasonNumber: z.int() }));
    await this.stopMonitoring(`series/${String(id)}`, (record) => ({
      ...record,
      monitorNewItems: "none",
      seasons: Seasons.parse(record["seasons"]).map((season) => ({
        ...season,
        monitored: false,
      })),
    }));
  }
}

export class RadarrClient extends LegacyArrClient {
  constructor(config: Config, transport: FetchTransport = fetch) {
    super("radarr", config, transport);
  }

  async titles(): Promise<LegacyTitle[]> {
    const [movies, queue] = await Promise.all([
      this.read(z.array(MovieSchema), "movie"),
      this.read(pageOf(z.object({ movieId: Id })), "queue", {
        pageSize: String(PAGE_SIZE),
      }),
    ]);
    const queued = new Set(queue.records.map((item) => item.movieId));
    return movies
      .filter((item) => item.tmdbId > 0)
      .map((item) => ({
        id: `radarr:${String(item.id)}`,
        kind: "movie",
        tmdbId: item.tmdbId,
        title: item.title,
        monitored: item.monitored,
        continuing: false,
        queued: queued.has(item.id),
        fileCount: item.movieFile === undefined ? 0 : 1,
        missing: [],
      }));
  }

  async files(id: number): Promise<string[]> {
    const movie = await this.read(MovieSchema, `movie/${String(id)}`);
    return movie.movieFile === undefined ? [] : [movie.movieFile.path];
  }

  async release(id: number) {
    await this.stopMonitoring(`movie/${String(id)}`, (record) => record);
  }
}
