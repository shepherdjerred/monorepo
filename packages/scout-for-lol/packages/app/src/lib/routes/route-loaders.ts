import type { LoaderFunctionArgs } from "react-router";
import {
  ChampionIdSchema,
  CompetitionIdSchema,
  DiscordGuildIdSchema,
  ExploreConversationIdSchema,
  PlayerIdSchema,
  ReportIdSchema,
  RiotMatchIdSchema,
} from "@scout-for-lol/data";
import { championScopeInput } from "#src/lib/champions/champion-pages.ts";
import { parsePlayerPageFilters } from "#src/lib/player/page-filters.ts";
import { playerHistoryInput } from "#src/lib/player/player-feed.ts";
import { playerSummaryInput } from "#src/lib/player/player-page.ts";
import { parsePlayerProfileFilters } from "#src/lib/player/player-profile-filters.ts";
import { ConsumerMatchupParamsSchema } from "#src/lib/routes/route-params.ts";
import { queryClient } from "#src/lib/query/query-client.ts";
import { trpcOptions } from "#src/lib/query/trpc-options.ts";
import { STALE_TIME_SLOW_LIST } from "#src/lib/query/stale-times.ts";
import { PROTECTED_QUERY_OPTIONS } from "#src/lib/query/protected-query-options.ts";
import { SESSION_QUERY_OPTIONS } from "#src/lib/query/session-query.ts";
import { ConsumerMatchParamsSchema } from "#src/lib/routes/route-params.ts";

/**
 * Data-router loaders. Every loader is **non-blocking**: it kicks off a
 * background prefetch through the shared {@link queryClient} and returns `null`
 * immediately. It never `ensureQueryData`s — loaders run before the session
 * check, and a throwing loader would break the login redirect. The prefetch
 * only warms the cache; the component's own `useQuery`/`useSuspenseQuery` still
 * owns loading and error state.
 *
 * Prefetch inputs and options mirror each component's query exactly so the
 * loader and the component key against the same cache entry (and share
 * staleTime where it affects caching).
 */

async function preloadQuery(query: Promise<unknown>): Promise<void> {
  try {
    await query;
  } catch {
    // Loaders only warm a cache. Their routes deliberately own error state.
    return;
  }
}

export function requireSessionLoader(): null {
  void preloadQuery(
    queryClient.query(
      trpcOptions.auth.sessionState.queryOptions(
        undefined,
        SESSION_QUERY_OPTIONS,
      ),
    ),
  );
  void preloadQuery(
    queryClient.query(
      trpcOptions.guild.listManageable.queryOptions(undefined, {
        staleTime: STALE_TIME_SLOW_LIST,
      }),
    ),
  );
  void preloadQuery(
    queryClient.query(trpcOptions.explore.status.queryOptions()),
  );
  void preloadQuery(
    queryClient.query(trpcOptions.consumerPlayer.status.queryOptions()),
  );
  void preloadQuery(queryClient.query(trpcOptions.dares.status.queryOptions()));
  void preloadQuery(
    queryClient.query(trpcOptions.challenge.status.queryOptions()),
  );
  return null;
}

export function daresLoader(): null {
  void preloadQuery(queryClient.query(trpcOptions.dares.status.queryOptions()));
  return null;
}

/**
 * Warm the operations probe and its queues.
 *
 * The probe is the route's gate, so prefetching it is what keeps the console
 * from showing a loading state before it can say whether this account may be
 * here at all. It still only warms the cache — the workspace's own query owns
 * the answer, refusals included.
 */
export function operationsLoader(): null {
  void preloadQuery(
    queryClient.query(
      trpcOptions.operations.availability.queryOptions(undefined, {
        retry: false,
      }),
    ),
  );
  void preloadQuery(
    queryClient.query(trpcOptions.operations.queues.queryOptions({})),
  );
  return null;
}

export function consumerPlayersLoader(): null {
  void preloadQuery(
    queryClient.query(
      trpcOptions.consumerPlayer.roster.queryOptions(
        undefined,
        PROTECTED_QUERY_OPTIONS,
      ),
    ),
  );
  return null;
}

/**
 * The player page reads with the filters in the URL: the summary, the newest
 * games and the rank history, the input a visit starts on.
 */
export function consumerPlayerLoader({
  params,
  request,
}: LoaderFunctionArgs): null {
  const parsed = PlayerIdSchema.safeParse(Number(params["playerId"]));
  if (!parsed.success) return null;
  const filters = parsePlayerPageFilters(new URL(request.url).searchParams);
  void preloadQuery(
    queryClient.query(
      trpcOptions.consumerPlayer.profileSummary.queryOptions(
        playerSummaryInput(parsed.data, filters),
        PROTECTED_QUERY_OPTIONS,
      ),
    ),
  );
  void preloadQuery(
    queryClient.query(
      trpcOptions.consumerPlayer.matchHistory.queryOptions(
        playerHistoryInput(parsed.data, filters),
        PROTECTED_QUERY_OPTIONS,
      ),
    ),
  );
  void preloadQuery(
    queryClient.query(
      trpcOptions.consumerPlayer.rankHistory.queryOptions(
        { playerId: parsed.data },
        PROTECTED_QUERY_OPTIONS,
      ),
    ),
  );
  return null;
}

export function consumerCompareLoader({ params }: LoaderFunctionArgs): null {
  const left = PlayerIdSchema.safeParse(Number(params["leftPlayerId"]));
  const right = PlayerIdSchema.safeParse(Number(params["rightPlayerId"]));
  if (!left.success || !right.success) return null;
  void preloadQuery(
    queryClient.query(
      trpcOptions.consumerPlayer.compare.queryOptions({
        leftPlayerId: left.data,
        rightPlayerId: right.data,
      }),
    ),
  );
  return null;
}

/**
 * The Live pages read every server the viewer shares, which is the input a
 * visit starts on; the routes use the same input so both share one cache entry.
 */
export function consumerLiveLoader(): null {
  void preloadQuery(
    queryClient.query(trpcOptions.consumerLive.list.queryOptions({})),
  );
  return null;
}

export function consumerLiveGameLoader({ params }: LoaderFunctionArgs): null {
  const parsed = RiotMatchIdSchema.safeParse(params["riotMatchId"]);
  if (!parsed.success) return null;
  void preloadQuery(
    queryClient.query(
      trpcOptions.consumerLive.game.queryOptions({
        riotMatchId: parsed.data,
      }),
    ),
  );
  return null;
}

export function consumerMatchupLoader({ params }: LoaderFunctionArgs): null {
  const parsed = ConsumerMatchupParamsSchema.safeParse(params);
  if (!parsed.success) return null;
  void preloadQuery(
    queryClient.query(
      trpcOptions.consumerChampion.matchup.queryOptions(parsed.data),
    ),
  );
  return null;
}

export function consumerServerLoader({ params }: LoaderFunctionArgs): null {
  const parsed = DiscordGuildIdSchema.safeParse(params["guildId"]);
  if (!parsed.success) return null;
  void preloadQuery(
    queryClient.query(
      trpcOptions.consumerGuild.server.queryOptions({ guildId: parsed.data }),
    ),
  );
  return null;
}

/**
 * Warm the match detail, the read the page paints from. The story waits for
 * the detail inside the component, so it is not preloaded: both are lake
 * reads and the page must not hold two slots before first paint.
 */
export function consumerMatchLoader({ params }: LoaderFunctionArgs): null {
  const parsed = ConsumerMatchParamsSchema.safeParse(params);
  if (!parsed.success) return null;
  void preloadQuery(
    queryClient.query(
      trpcOptions.consumerMatch.detail.queryOptions(
        { playerId: parsed.data.playerId, matchId: parsed.data.matchId },
        PROTECTED_QUERY_OPTIONS,
      ),
    ),
  );
  return null;
}

/**
 * The champion pages read with the filters in the URL and every server
 * selected, which is the input a visit starts on.
 */
function championLoaderScope(request: Request) {
  return championScopeInput(
    parsePlayerProfileFilters(new URL(request.url).searchParams),
    undefined,
  );
}

export function consumerChampionsLoader({ request }: LoaderFunctionArgs): null {
  void preloadQuery(
    queryClient.query(
      trpcOptions.consumerChampion.index.queryOptions(
        championLoaderScope(request),
      ),
    ),
  );
  return null;
}

export function consumerChampionLoader({
  params,
  request,
}: LoaderFunctionArgs): null {
  const parsed = ChampionIdSchema.safeParse(Number(params["championId"]));
  if (!parsed.success) return null;
  const scope = championLoaderScope(request);
  const championId = parsed.data;
  void preloadQuery(
    queryClient.query(
      trpcOptions.consumerChampion.compare.queryOptions({
        championId,
        ...scope,
        cohort: "qualified",
        sort: "win_rate",
      }),
    ),
  );
  void preloadQuery(
    queryClient.query(
      trpcOptions.consumerChampion.compare.queryOptions({
        championId,
        ...scope,
        cohort: "small_sample",
        sort: "games",
      }),
    ),
  );
  void preloadQuery(
    queryClient.query(trpcOptions.consumerChampion.index.queryOptions(scope)),
  );
  return null;
}

async function warmHome(): Promise<void> {
  const status = await queryClient.query(
    trpcOptions.consumerPlayer.status.queryOptions(),
  );
  if (status.state !== "available") return;
  await queryClient.query(trpcOptions.consumerHome.overview.queryOptions());
}

/**
 * Home is for someone with consumer access: warm the access check, and the page
 * with it once the check says yes. Everyone else only pays for the check.
 */
export function homeLoader(): null {
  void preloadQuery(warmHome());
  return null;
}

export function guildLoader({ params }: LoaderFunctionArgs): null {
  const { guildId } = params;
  if (guildId === undefined) return null;
  void preloadQuery(
    queryClient.query(
      trpcOptions.guild.listChannels.queryOptions(
        { guildId },
        { staleTime: STALE_TIME_SLOW_LIST },
      ),
    ),
  );
  return null;
}

export function subscriptionsLoader({ params }: LoaderFunctionArgs): null {
  const { guildId } = params;
  if (guildId === undefined) return null;
  void preloadQuery(
    queryClient.infiniteQuery(
      trpcOptions.subscription.list.infiniteQueryOptions(
        { guildId, limit: 50 },
        { getNextPageParam: (lastPage) => lastPage.nextCursor },
      ),
    ),
  );
  return null;
}

export function playersLoader({ params }: LoaderFunctionArgs): null {
  const { guildId } = params;
  if (guildId === undefined) return null;
  void preloadQuery(
    queryClient.infiniteQuery(
      trpcOptions.player.listPlayers.infiniteQueryOptions(
        { guildId, limit: 50 },
        {
          getNextPageParam: (lastPage) => lastPage.nextCursor,
          staleTime: STALE_TIME_SLOW_LIST,
        },
      ),
    ),
  );
  return null;
}

export function playerDetailLoader({ params }: LoaderFunctionArgs): null {
  const { guildId, alias } = params;
  if (guildId === undefined || alias === undefined) return null;
  void preloadQuery(
    queryClient.query(
      trpcOptions.player.getPlayer.queryOptions({ guildId, alias }),
    ),
  );
  return null;
}

export function competitionsLoader({ params }: LoaderFunctionArgs): null {
  const { guildId } = params;
  if (guildId === undefined) return null;
  void preloadQuery(
    queryClient.infiniteQuery(
      trpcOptions.competition.list.infiniteQueryOptions(
        { guildId, activeOnly: true, limit: 50 },
        {
          getNextPageParam: (lastPage) => lastPage.nextCursor,
          staleTime: STALE_TIME_SLOW_LIST,
        },
      ),
    ),
  );
  return null;
}

export function competitionDetailLoader({ params }: LoaderFunctionArgs): null {
  const { guildId, competitionId } = params;
  if (guildId === undefined || competitionId === undefined) return null;
  const parsed = CompetitionIdSchema.safeParse(Number(competitionId));
  if (!parsed.success) return null;
  void preloadQuery(
    queryClient.query(
      trpcOptions.competition.get.queryOptions({
        guildId,
        competitionId: parsed.data,
      }),
    ),
  );
  return null;
}

export function reportsLoader({ params }: LoaderFunctionArgs): null {
  const { guildId } = params;
  if (guildId === undefined) return null;
  void preloadQuery(
    queryClient.query(
      trpcOptions.report.list.queryOptions(
        { guildId },
        { staleTime: STALE_TIME_SLOW_LIST },
      ),
    ),
  );
  return null;
}

export function reportDetailLoader({ params }: LoaderFunctionArgs): null {
  const { guildId, reportId } = params;
  if (guildId === undefined || reportId === undefined) return null;
  const parsed = ReportIdSchema.safeParse(Number(reportId));
  if (!parsed.success) return null;
  void preloadQuery(
    queryClient.query(
      trpcOptions.report.get.queryOptions({ guildId, reportId: parsed.data }),
    ),
  );
  return null;
}

export function exploreLoader({ params }: LoaderFunctionArgs): null {
  void preloadQuery(
    queryClient.query(trpcOptions.explore.status.queryOptions()),
  );
  void preloadQuery(queryClient.query(trpcOptions.explore.list.queryOptions()));
  const { conversationId } = params;
  if (conversationId === undefined) return null;
  const parsed = ExploreConversationIdSchema.safeParse(conversationId);
  if (!parsed.success) return null;
  void preloadQuery(
    queryClient.query(
      trpcOptions.explore.get.queryOptions({ conversationId: parsed.data }),
    ),
  );
  return null;
}

export function auditLoader({ params }: LoaderFunctionArgs): null {
  const { guildId } = params;
  if (guildId === undefined) return null;
  void preloadQuery(
    queryClient.infiniteQuery(
      trpcOptions.subscription.listAuditLog.infiniteQueryOptions(
        { guildId, limit: 50 },
        {
          getNextPageParam: (lastPage) => lastPage.nextCursor,
          staleTime: STALE_TIME_SLOW_LIST,
        },
      ),
    ),
  );
  return null;
}

export function accessLoader({ params }: LoaderFunctionArgs): null {
  const { guildId } = params;
  if (guildId === undefined) return null;
  void preloadQuery(
    queryClient.query(
      trpcOptions.roles.list.queryOptions(
        { guildId },
        { staleTime: STALE_TIME_SLOW_LIST },
      ),
    ),
  );
  return null;
}
