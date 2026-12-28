import { useMemo } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { DEFAULT_ACCOUNT_PREFERENCES } from "@shepherdjerred/orange/shared/choices.ts";
import type {
  ChronoFilter,
  ViewerState,
} from "@shepherdjerred/orange/shared/types.ts";
import { FilterStrip } from "@shepherdjerred/orange/client/components/filter-strip.tsx";
import { TextTabs } from "@shepherdjerred/orange/client/components/text-tabs.tsx";
import {
  useFilteredStories,
  useFilters,
} from "@shepherdjerred/orange/client/lib/use-filters.ts";
import { PageTitle } from "@shepherdjerred/orange/client/lib/page-title.tsx";
import {
  formatCalendarDayLabel,
  useViewerTimeZone,
} from "@shepherdjerred/orange/client/lib/time.ts";
import { useTRPC } from "@shepherdjerred/orange/client/lib/trpc.ts";
import { useStoryActions, useStoryShortcuts } from "./feed-actions.ts";
import { StoryActionError, StoryListItems } from "./feed-shared.tsx";

const FILTER_OPTIONS: readonly {
  readonly value: ChronoFilter;
  readonly label: string;
}[] = [
  { value: "top10", label: "top 10" },
  { value: "top20", label: "top 20" },
  { value: "top50pct", label: "top 50%" },
  { value: "homepage", label: "homepage" },
  { value: "all", label: "all" },
];

export function ChronoPage(props: {
  readonly filter: ChronoFilter | undefined;
  readonly viewer: ViewerState | undefined;
}) {
  const trpc = useTRPC();
  const navigate = useNavigate();
  const prefs =
    props.viewer?.account?.preferences ?? DEFAULT_ACCOUNT_PREFERENCES;
  const activeFilter = props.filter ?? prefs.chronoFilter;
  const timeZone = useViewerTimeZone();

  const query = useInfiniteQuery(
    trpc.feeds.chrono.infiniteQueryOptions(
      { filter: activeFilter, timeZone },
      { getNextPageParam: (lastPage) => lastPage.nextBeforeDay },
    ),
  );
  const days = useMemo(
    () => query.data?.pages.flatMap((page) => page.days) ?? [],
    [query.data],
  );
  const items = useMemo(() => days.flatMap((day) => day.items), [days]);
  const actions = useStoryActions(props.viewer);
  const filters = useFilters(props.viewer);
  const stories = useFilteredStories(items, filters.active);
  const focusedId = useStoryShortcuts(stories.visible, actions, props.viewer);

  // Stories are numbered from 1 within each day.
  const visibleDays = useMemo(() => {
    const visible = new Set(stories.visible);
    return days
      .map(({ day, items: dayItems }) => ({
        day,
        items: dayItems
          .filter((story) => visible.has(story))
          .map((story, index) => ({ ...story, rank: index + 1 })),
      }))
      .filter((day) => day.items.length > 0);
  }, [days, stories.visible]);

  return (
    <div>
      <PageTitle name="Chronological" />
      <h1 className="sr-only">Chronological</h1>
      <TextTabs
        label="Stories to show"
        value={activeFilter}
        options={FILTER_OPTIONS}
        onSelect={(filter) => {
          void navigate({ to: "/chrono", search: { filter } });
        }}
      />
      <StoryActionError actions={actions} />

      <LoadingBlock values={{ chrono: Loaded.fromQuery(query) }}>
        {(_values, meta) => (
          <>
            {meta.errors.length > 0 && (
              <div className="hn-banner hn-banner-warn" role="status">
                Couldn&apos;t refresh. Showing the last stories loaded.
              </div>
            )}

            <FilterStrip filters={filters.active} stories={stories} />

            {items.length === 0 && (
              <p className="hn-loading-box">No stories yet.</p>
            )}
            {visibleDays.map(({ day, items: dayItems }) => (
              <section key={day}>
                <h2 className="hn-day">
                  {formatCalendarDayLabel(day, timeZone)}
                </h2>
                <StoryListItems
                  items={dayItems}
                  filters={filters.active}
                  focusedId={focusedId}
                  viewer={props.viewer}
                  actions={actions}
                />
              </section>
            ))}

            {query.hasNextPage && (
              <div className="hn-pagination">
                <button
                  type="button"
                  disabled={query.isFetchingNextPage}
                  onClick={() => {
                    void query.fetchNextPage();
                  }}
                >
                  {query.isFetchingNextPage ? "Loading…" : "More"}
                </button>
              </div>
            )}
          </>
        )}
      </LoadingBlock>
    </div>
  );
}
