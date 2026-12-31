import {
  COMPETITION_STATES,
  competitionMineInput,
  MINE_QUERY_OPTIONS,
  REPORT_MINE_INPUT,
} from "#src/lib/mine-queries.ts";
import { queryClient } from "#src/lib/query/query-client.ts";
import { trpcOptions } from "#src/lib/query/trpc-options.ts";
import { preloadQuery } from "#src/lib/routes/route-loaders.ts";

export function myCompetitionsLoader(): null {
  for (const state of COMPETITION_STATES) {
    void preloadQuery(
      queryClient.infiniteQuery(
        trpcOptions.competition.mine.infiniteQueryOptions(
          competitionMineInput(state),
          MINE_QUERY_OPTIONS,
        ),
      ),
    );
  }
  return null;
}

export function myReportsLoader(): null {
  void preloadQuery(
    queryClient.infiniteQuery(
      trpcOptions.report.mine.infiniteQueryOptions(
        REPORT_MINE_INPUT,
        MINE_QUERY_OPTIONS,
      ),
    ),
  );
  return null;
}
