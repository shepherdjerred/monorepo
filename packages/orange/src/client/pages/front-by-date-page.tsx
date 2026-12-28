import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import type {
  StoryItem,
  ViewerState,
} from "@shepherdjerred/orange/shared/types.ts";
import {
  shiftIsoDay,
  shiftIsoMonth,
  shiftIsoYear,
  todayIsoDay,
} from "@shepherdjerred/orange/client/lib/time.ts";
import {
  useFilteredStories,
  useFilters,
} from "@shepherdjerred/orange/client/lib/use-filters.ts";
import { FilterStrip } from "@shepherdjerred/orange/client/components/filter-strip.tsx";
import { PageTitle } from "@shepherdjerred/orange/client/lib/page-title.tsx";
import { useTRPC } from "@shepherdjerred/orange/client/lib/trpc.ts";
import { useStoryActions, useStoryShortcuts } from "./feed-actions.ts";
import { StoryActionError, StoryListItems } from "./feed-shared.tsx";

const NO_STORIES: readonly StoryItem[] = [];

export default function FrontByDatePage(props: {
  readonly day: string | undefined;
  readonly page: number;
  readonly viewer: ViewerState | undefined;
}) {
  const trpc = useTRPC();
  const navigate = useNavigate();
  const activeDay = props.day ?? shiftIsoDay(todayIsoDay(), -1);
  const query = useQuery(
    trpc.feeds.frontByDate.queryOptions(
      { day: activeDay, page: props.page },
      { staleTime: activeDay < todayIsoDay() ? 5 * 60_000 : 60_000 },
    ),
  );
  const loaded = Loaded.fromQuery(query);
  const actions = useStoryActions(props.viewer);
  const filters = useFilters(props.viewer);
  const stories = useFilteredStories(
    query.data?.items ?? NO_STORIES,
    filters.active,
  );
  const focusedId = useStoryShortcuts(stories.visible, actions, props.viewer);
  return (
    <div>
      <PageTitle name={`Front page for ${activeDay}`} />
      <div className="hn-block hn-inline">
        <h1>Front page for {activeDay}</h1>
        <Link
          to="/front"
          search={{ day: shiftIsoYear(activeDay, -1), page: 1 }}
        >
          -1y
        </Link>
        <Link
          to="/front"
          search={{ day: shiftIsoMonth(activeDay, -1), page: 1 }}
        >
          -1m
        </Link>
        <Link to="/front" search={{ day: shiftIsoDay(activeDay, -1), page: 1 }}>
          -1d
        </Link>
        {activeDay < todayIsoDay() && (
          <Link
            to="/front"
            search={{ day: shiftIsoDay(activeDay, 1), page: 1 }}
          >
            +1d
          </Link>
        )}
        {shiftIsoMonth(activeDay, 1) <= todayIsoDay() && (
          <Link
            to="/front"
            search={{ day: shiftIsoMonth(activeDay, 1), page: 1 }}
          >
            +1m
          </Link>
        )}
        {shiftIsoYear(activeDay, 1) <= todayIsoDay() && (
          <Link
            to="/front"
            search={{ day: shiftIsoYear(activeDay, 1), page: 1 }}
          >
            +1y
          </Link>
        )}
        <input
          type="date"
          aria-label="Go to a date"
          value={activeDay}
          max={todayIsoDay()}
          onChange={(e) => {
            if (e.target.value.length === 10) {
              void navigate({
                to: "/front",
                search: { day: e.target.value, page: 1 },
              });
            }
          }}
        />
      </div>
      <StoryActionError actions={actions} />

      <LoadingBlock values={{ feed: loaded }}>
        {({ feed }) => (
          <>
            <FilterStrip filters={filters.active} stories={stories} />
            <StoryListItems
              items={stories.visible}
              filters={filters.active}
              focusedId={focusedId}
              viewer={props.viewer}
              actions={actions}
            />
            {(feed.page > 1 || feed.hasMore) && (
              <div className="hn-pagination">
                {feed.page > 1 && (
                  <Link
                    to="/front"
                    rel="prev"
                    search={{ day: activeDay, page: feed.page - 1 }}
                  >
                    Previous
                  </Link>
                )}
                {feed.hasMore && (
                  <Link
                    to="/front"
                    rel="next"
                    search={{ day: activeDay, page: feed.page + 1 }}
                  >
                    More
                  </Link>
                )}
              </div>
            )}
          </>
        )}
      </LoadingBlock>
    </div>
  );
}
