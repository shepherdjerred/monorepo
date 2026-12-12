import { z } from "zod";
import {
  boundedBytes,
  IntegrationError,
  request,
  type FetchTransport,
} from "#integrations/http.ts";
import type { TmdbClient } from "#integrations/tmdb.ts";

type TmdbPath = Parameters<TmdbClient["chartPage"]>[0];
type ImdbChart = `${"MOST_POPULAR" | "TOP_RATED"}_${"MOVIES" | "TV_SHOWS"}`;
export type Chart =
  | { provider: "imdb"; path: ImdbChart }
  | { provider: "tmdb"; path: TmdbPath };

export function chartDefinitions(
  section: "movie" | "show",
): Map<string, Chart> {
  const type = section === "movie" ? "movie" : "tv";
  const imdb = section === "movie" ? "MOVIES" : "TV_SHOWS";
  const charts = new Map<string, Chart>([
    ["IMDb Popular", { provider: "imdb", path: `MOST_POPULAR_${imdb}` }],
    ["IMDb Top 250", { provider: "imdb", path: `TOP_RATED_${imdb}` }],
    ["TMDb Popular", { provider: "tmdb", path: `${type}/popular` }],
    ["TMDb Top Rated", { provider: "tmdb", path: `${type}/top_rated` }],
    ["TMDb Trending", { provider: "tmdb", path: `trending/${type}/week` }],
  ]);
  if (section === "show") {
    charts.set("TMDb Airing Today", {
      provider: "tmdb",
      path: "tv/airing_today",
    });
    charts.set("TMDb On The Air", { provider: "tmdb", path: "tv/on_the_air" });
  }
  return charts;
}

const ImdbResponse = z.object({
  errors: z.never().optional(),
  data: z.object({
    chartTitles: z.object({
      edges: z
        .array(
          z.object({
            node: z.object({ id: z.string().regex(/^tt\d{7,12}$/u) }),
          }),
        )
        .max(250),
      total: z.int().positive(),
    }),
  }),
});

async function imdbTitles(
  chart: ImdbChart,
  signal: AbortSignal,
  transport: FetchTransport,
) {
  const limit = chart.startsWith("TOP_RATED") ? 250 : 100;
  const query = `{chartTitles(chart:{chartType:${chart}},first:${String(limit)}){edges{node{id}} total}}`;
  const response = await request(
    transport,
    "imdb",
    new URL("https://api.graphql.imdb.com/"),
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-imdb-client-name": "imdb-web-next",
      },
      body: JSON.stringify({ query }),
      signal,
    },
  );
  const bytes = await boundedBytes(response, 128 * 1024, "imdb");
  const parsed = ImdbResponse.safeParse(
    JSON.parse(new TextDecoder().decode(bytes)),
  );
  if (!parsed.success) throw new IntegrationError("imdb", "invalid-response");
  const { edges, total } = parsed.data.data.chartTitles;
  const ids = new Set(edges.map(({ node }) => "imdb://" + node.id));
  if (total < limit || ids.size !== limit || edges.length !== limit)
    throw new IntegrationError("imdb", "invalid-response");
  return ids;
}

/** TMDb caches each page independently. Its reported totals fluctuate, and
 * adjacent pages can share titles. Compare the first 100 ranks, deduplicate
 * by ID, and reject an incomplete or repeated page. */
export async function chartTitles(
  chart: Chart,
  tmdb: Pick<TmdbClient, "chartPage">,
  signal: AbortSignal,
  transport: FetchTransport = fetch,
): Promise<Set<string>> {
  if (chart.provider === "imdb")
    return imdbTitles(chart.path, signal, transport);
  const ids = new Set<string>();
  let expected = 100;
  let ranks = 0;
  for (let page = 1; page <= 5 && ranks < expected; page++) {
    const batch = await tmdb.chartPage(chart.path, page, signal);
    if (page === 1) expected = Math.min(batch.total_results, 100);
    const before = ids.size;
    if (
      batch.page !== page ||
      batch.total_pages < page ||
      Math.min(batch.total_results, 100) !== expected ||
      batch.results.length !== Math.min(20, expected - ranks) ||
      new Set(batch.results.map((item) => item.id)).size !==
        batch.results.length
    )
      throw new IntegrationError("tmdb", "invalid-response");
    for (const item of batch.results) ids.add("tmdb://" + String(item.id));
    if (ids.size === before)
      throw new IntegrationError("tmdb", "invalid-response");
    ranks += batch.results.length;
  }
  if (ranks !== expected)
    throw new IntegrationError("tmdb", "invalid-response");
  return ids;
}
