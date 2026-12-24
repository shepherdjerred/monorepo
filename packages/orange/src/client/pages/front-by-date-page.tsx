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
  todayIsoDay,
} from "@shepherdjerred/orange/client/lib/time.ts";
import {
  useFilteredStories,
  useFilters,
} from "@shepherdjerred/orange/client/lib/use-filters.ts";
import { FilterStrip } from "@shepherdjerred/orange/client/components/filter-strip.tsx";
import { useTRPC } from "@shepherdjerred/orange/client/lib/trpc.ts";
import { StoryListItems, useStoryActions } from "./feed-shared.tsx";

const NO_STORIES: readonly StoryItem[] = [];

export function FrontByDatePage(props: {
  readonly day: string | undefined;
  readonly page: number;
  readonly viewer: ViewerState | undefined;
}) {
  const trpc = useTRPC();
  const navigate = useNavigate();
  const activeDay = props.day ?? shiftIsoDay(todayIsoDay(), -1);
  const query = useQuery(
    trpc.feeds.frontByDate.queryOptions({ day: activeDay, page: props.page }),
  );
  const loaded = Loaded.fromQuery(query);
  const actions = useStoryActions(props.viewer);
  const filters = useFilters(props.viewer);
  const stories = useFilteredStories(
    query.data?.items ?? NO_STORIES,
    filters.active,
  );

  return (
    <div>
      <div className="hn-chrono-bar">
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: "8px",
            flexWrap: "wrap",
          }}
        >
          <h1 style={{ margin: 0, fontSize: "13.5px" }}>
            Front page for {activeDay}
          </h1>
          <Link
            to="/front"
            search={{ day: shiftIsoDay(activeDay, -1), page: 1 }}
            className="hn-btn"
          >
            ← Prev day
          </Link>
          <Link
            to="/front"
            search={{ day: shiftIsoDay(activeDay, 1), page: 1 }}
            className="hn-btn"
          >
            Next day →
          </Link>
        </div>
        <label
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: "6px",
            fontSize: "12px",
          }}
        >
          <span>Jump to date:</span>
          <input
            type="date"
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
        </label>
      </div>

      <LoadingBlock values={{ feed: loaded }}>
        {({ feed }) => (
          <>
            <FilterStrip filters={filters.active} stories={stories} />
            <StoryListItems
              items={stories.visible}
              filters={filters.active}
              focusIdx={-1}
              viewer={props.viewer}
              actions={actions}
            />
            <div className="hn-pagination">
              {feed.page > 1 && (
                <Link
                  to="/front"
                  search={{ day: activeDay, page: feed.page - 1 }}
                >
                  ← Prev
                </Link>
              )}
              {feed.hasMore && (
                <Link
                  to="/front"
                  search={{ day: activeDay, page: feed.page + 1 }}
                >
                  More →
                </Link>
              )}
            </div>
          </>
        )}
      </LoadingBlock>
    </div>
  );
}
