import { useRouteGuildId } from "#src/lib/routes/route-params.ts";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { StaleState } from "@scout-for-lol/design-system/domain/states";
import type { DiscordGuildId } from "@scout-for-lol/data";
import { useInfiniteQuery } from "@tanstack/react-query";
import {
  CompetitionListView,
  type MoreControl,
} from "#src/components/competition/competition-list-view.tsx";
import {
  FriendlyPageLoading,
  FriendlyPageUnavailable,
} from "#src/components/friendly-page.tsx";
import { usePermissions } from "#src/hooks/use-permissions.ts";
import { STALE_TIME_SLOW_LIST } from "#src/lib/query/stale-times.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";

export function CompetitionList() {
  const guildId = useRouteGuildId();
  if (guildId === undefined) {
    return <p className="text-sm text-scout-danger">Missing guild id</p>;
  }
  return <ServerCompetitions guildId={guildId} />;
}

/** One server's competitions, a page at a time. */
function useCompetitions(guildId: DiscordGuildId, activeOnly: boolean) {
  const trpc = useTRPC();
  return useInfiniteQuery(
    trpc.competition.list.infiniteQueryOptions(
      { guildId, activeOnly, limit: 50 },
      {
        getNextPageParam: (lastPage) => lastPage.nextCursor,
        staleTime: STALE_TIME_SLOW_LIST,
      },
    ),
  );
}

function more(query: ReturnType<typeof useCompetitions>): MoreControl {
  return query.hasNextPage
    ? {
        busy: query.isFetchingNextPage,
        load: () => void query.fetchNextPage(),
      }
    : undefined;
}

function ServerCompetitions(props: { guildId: DiscordGuildId }) {
  const { guildId } = props;
  const { perms } = usePermissions(guildId);
  // Running and coming up is its own read, so an old competition that is still
  // running is never lost behind newer finished ones.
  const current = useCompetitions(guildId, true);
  const all = useCompetitions(guildId, false);

  const currentValue = Loaded.map(Loaded.fromQuery(current), ({ pages }) =>
    pages.flatMap((page) => page.items),
  );
  const finished = (all.data?.pages ?? [])
    .flatMap((page) => page.items)
    .filter((item) => item.status === "ENDED" || item.status === "CANCELLED");

  return (
    <LoadingBlock
      values={{ competitions: currentValue }}
      fallback={<FriendlyPageLoading />}
      renderError={(errors) => (
        <FriendlyPageUnavailable
          id="competitions-h"
          title="Competitions"
          lead={Loaded.messageOf(errors[0].error)}
          onRetry={() => void current.refetch()}
        />
      )}
    >
      {({ competitions }, meta) => (
        <>
          <StaleState errors={meta.errors} />
          <CompetitionListView
            guildId={guildId}
            current={competitions}
            finished={finished}
            moreCurrent={more(current)}
            moreFinished={more(all)}
            finishedError={
              all.isError && all.data === undefined
                ? { retry: () => void all.refetch() }
                : undefined
            }
            canCreate={perms.can("competitions", "create")}
          />
        </>
      )}
    </LoadingBlock>
  );
}
