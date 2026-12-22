import { PlaybackTimelineSchema } from "#shared/household/playback.ts";
import {
  HistoryAggregateStatsSchema,
  WatchedCatalogResponseSchema,
} from "#shared/watch-history/contract.ts";
import {
  endpoint,
  type FixtureEndpoint,
} from "#testing/fixture-api/endpoint.ts";
import {
  playbackStatistics,
  playbackTimeline,
} from "#testing/fixture-api/fixtures/playback.ts";
import { watchedCatalog } from "#testing/fixture-api/fixtures/watched.ts";

export const WATCH_HISTORY_ENDPOINTS: readonly FixtureEndpoint[] = [
  endpoint({
    path: "/watched",
    schema: WatchedCatalogResponseSchema,
    respond: (request) => watchedCatalog(request.query, request.scenario),
    samples: [
      "/watched",
      "/watched?kind=series&onDisk=off_disk",
      "/watched?q=breaking&sort=most_watched",
    ],
  }),
  endpoint({
    path: "/history",
    schema: PlaybackTimelineSchema.extend({
      stats: HistoryAggregateStatsSchema,
    }),
    respond: (request) => {
      const params = new URLSearchParams(request.query);
      params.set("view", "timeline");
      const timeline = playbackTimeline({ ...request, query: params });
      const stats = playbackStatistics(request.query, request);
      return {
        ...timeline,
        stats: {
          totalPlays: stats.totalPlays ?? stats.plays,
          uniqueTitles: stats.uniqueTitles ?? stats.topTitles.length,
          earliestWatchedAt: stats.earliestWatchedAt ?? null,
        },
      };
    },
    samples: ["/history", "/history?search=bear"],
  }),
];
